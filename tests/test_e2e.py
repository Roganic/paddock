from __future__ import annotations

import os
import subprocess
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

import yaml


FORGEFLOW_ROOT = Path("/Users/roganic/Documents/ObsidianVault/20-Projects/Incubating/ForgeFlow")
SCRIPTS_DIR = FORGEFLOW_ROOT / "scripts"


class ForgeFlowE2ETest(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.base = Path(self.tempdir.name)
        self.framework = self.base / "forgeflow"
        self.repo = self.base / "repo"
        self.worktrees = self.base / "worktrees"
        self.bin_dir = self.base / "bin"

        (self.framework / "projects").mkdir(parents=True)
        (self.framework / "runtime" / "projects" / "demo" / "dispatch").mkdir(parents=True)
        (self.framework / "runtime" / "projects" / "demo" / "runs" / "logs").mkdir(parents=True)
        (self.framework / "runtime" / "projects" / "demo" / "locks").mkdir(parents=True)
        (self.framework / "runtime" / "projects" / "demo" / "plans").mkdir(parents=True)
        (self.framework / "templates").mkdir(parents=True)
        (self.repo / ".forgeflow").mkdir(parents=True)
        (self.bin_dir).mkdir(parents=True)
        self.worktrees.mkdir(parents=True)

        self._write(self.framework / "templates" / "coordinator.md", "# coordinator\n")
        self._write(self.framework / "templates" / "claude-worker.md", "# worker\n")
        self._write(self.framework / "templates" / "codex-worker.md", "# worker\n")
        self._write(self.framework / "templates" / "codex-integrator.md", "# integrator\n")
        self._write(self.framework / "runtime" / "projects" / "demo" / "board.md", "# board\n")
        self._write(self.framework / "runtime" / "projects" / "demo" / "reviews.md", "# reviews\n")
        self._write(
            self.framework / "runtime" / "projects" / "demo" / "tasks.yaml",
            textwrap.dedent(
                """
                tasks:
                - id: task-a
                  title: First task
                  role: claude_worker
                  status: ready
                  branch: wt/task-a
                  worktree: {worktrees}/task-a
                  path_scope:
                    - work/**
                    - docs/sessions/**
                  depends_on: []
                  outputs:
                    - work/task-a.txt
                - id: task-b
                  title: Follow-up
                  role: claude_worker
                  status: todo
                  branch: wt/task-b
                  worktree: {worktrees}/task-b
                  path_scope:
                    - work/**
                    - docs/sessions/**
                  depends_on:
                    - task-a
                  outputs:
                    - work/task-b.txt
                """.format(worktrees=self.worktrees)
            ).strip()
            + "\n",
        )
        self._write(
            self.framework / "projects" / "demo.yaml",
            textwrap.dedent(
                f"""
                slug: demo
                name: Demo
                repo_root: {self.repo}
                worktrees_root: {self.worktrees}
                runtime_root: {self.framework / 'runtime' / 'projects' / 'demo'}
                project_meta_path: {self.repo / '.forgeflow' / 'project.yaml'}
                """
            ).strip()
            + "\n",
        )
        self._write(
            self.repo / ".forgeflow" / "project.yaml",
            textwrap.dedent(
                """
                slug: demo
                name: Demo
                """
            ).strip()
            + "\n",
        )
        self._write(self.repo / "README.md", "# demo\n")
        self._write(self.repo / "AGENTS.md", "# agents\n")
        self._write(self.repo / "CHECKPOINTS.md", "# checkpoints\n")
        (self.repo / "work").mkdir(parents=True)
        (self.repo / "docs" / "sessions").mkdir(parents=True)

        self._git("init")
        self._git("checkout", "-b", "main")
        self._git("config", "user.name", "ForgeFlow Test")
        self._git("config", "user.email", "forgeflow@example.com")
        self._git("add", ".")
        self._git("commit", "-m", "init")

        self._write(
            self.bin_dir / "claude",
            textwrap.dedent(
                """
                #!/bin/zsh
                prompt="${@: -1}"
                task_id=$(printf '%s' "$prompt" | sed -n 's/^任务 ID：//p' | head -n1)
                mkdir -p work docs/sessions
                print "$task_id done" > "work/${task_id}.txt"
                print "# $task_id" > "docs/sessions/2026-03-22-${task_id}.md"
                git add work docs/sessions
                git commit -m "complete ${task_id}" >/dev/null
                print OK
                """
            ).strip()
            + "\n",
        )
        os.chmod(self.bin_dir / "claude", 0o755)
        self._write(
            self.bin_dir / "codex",
            textwrap.dedent(
                """
                #!/bin/zsh
                if [[ "$1" == "exec" ]]; then
                  if [[ "${@: -1}" == "-" ]]; then
                    prompt=$(cat)
                  else
                    prompt="${@: -1}"
                  fi
                  plan_path=$(printf '%s' "$prompt" | sed -n 's/^- `\\(.*plans\\/.*\\.yaml\\)`$/\\1/p' | head -n1)
                  if [[ -n "$plan_path" ]]; then
                    mkdir -p "${plan_path:h}"
                    cat > "$plan_path" <<PLAN
                actions:
                  - type: add_task
                    task:
                      id: task-c
                      title: Planned task
                      role: claude_worker
                      status: ready
                      branch: wt/task-c
                      worktree: __WORKTREES__/task-c
                      path_scope:
                        - work/**
                        - docs/sessions/**
                      depends_on:
                        - task-b
                      outputs:
                        - work/task-c.txt
                PLAN
                    python3 - <<'PY'
                from pathlib import Path
                path = Path("$plan_path")
                text = path.read_text(encoding="utf-8").replace("__WORKTREES__", "$FORGEFLOW_TEST_WORKTREES")
                path.write_text(text, encoding="utf-8")
                PY
                  fi
                fi
                print OK
                """
            ).strip()
            + "\n",
        )
        os.chmod(self.bin_dir / "codex", 0o755)

        self.env = os.environ.copy()
        self.env.update(
            {
                "FORGEFLOW_ROOT": str(self.framework),
                "FORGEFLOW_PROJECT": "demo",
                "PATH": f"{self.bin_dir}:{self.env['PATH']}",
                "FORGEFLOW_TEST_WORKTREES": str(self.worktrees),
                "HTTP_PROXY": "http://127.0.0.1:7897",
                "HTTPS_PROXY": "http://127.0.0.1:7897",
                "ALL_PROXY": "http://127.0.0.1:7897",
                "NO_PROXY": "localhost,127.0.0.1,::1",
                "NODE_OPTIONS": "--use-env-proxy",
            }
        )

    def tearDown(self) -> None:
        self.tempdir.cleanup()

    def _write(self, path: Path, content: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def _git(self, *args: str) -> None:
        subprocess.run(["git", *args], cwd=self.repo, check=True, capture_output=True, text=True)

    def _run_script(self, name: str, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["python3", str(SCRIPTS_DIR / name), *args],
            cwd=FORGEFLOW_ROOT,
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        )

    def test_supervisor_progresses_tasks_and_applies_plan(self) -> None:
        outputs = []
        task_c_seen = False
        for _ in range(15):
            result = self._run_script(
                "supervisor.py",
                "--once",
                "--max-parallel",
                "1",
                "--min-ready-threshold",
                "1",
                "--coordinator-cooldown-seconds",
                "1",
            )
            outputs.append(result.stdout)
            tasks = yaml.safe_load((self.framework / "runtime" / "projects" / "demo" / "tasks.yaml").read_text(encoding="utf-8"))
            status = {task["id"]: task["status"] for task in tasks["tasks"]}
            if "task-c" in status:
                task_c_seen = True
                break
            time.sleep(0.2)
        self.assertTrue(any("Starting coordinator" in output for output in outputs), outputs)
        self.assertTrue(task_c_seen, outputs)

        tasks = yaml.safe_load((self.framework / "runtime" / "projects" / "demo" / "tasks.yaml").read_text(encoding="utf-8"))
        status = {task["id"]: task["status"] for task in tasks["tasks"]}
        self.assertEqual(status["task-a"], "merged")
        self.assertEqual(status["task-b"], "merged")
        self.assertIn(status["task-c"], {"ready", "in_progress", "review", "merged"})

    def test_review_queue_does_not_spawn_coordinator(self) -> None:
        runtime = self.framework / "runtime" / "projects" / "demo"
        runtime.joinpath("tasks.yaml").write_text(
            textwrap.dedent(
                f"""
                tasks:
                - id: stuck-review
                  title: Review
                  role: claude_worker
                  status: review
                  branch: wt/stuck-review
                  worktree: {self.worktrees}/stuck-review
                  path_scope:
                    - work/**
                  depends_on: []
                  outputs:
                    - work/stuck.txt
                """
            ).strip()
            + "\n",
            encoding="utf-8",
        )
        (self.repo / "dirty.tmp").write_text("dirty\n", encoding="utf-8")

        self._run_script("supervisor.py", "--once", "--max-parallel", "1", "--min-ready-threshold", "1", "--coordinator-cooldown-seconds", "1")
        self._run_script("supervisor.py", "--once", "--max-parallel", "1", "--min-ready-threshold", "1", "--coordinator-cooldown-seconds", "1")

        reviews_text = (runtime / "reviews.md").read_text(encoding="utf-8")
        self.assertEqual(reviews_text.count("Main worktree is dirty; skipping auto-merge."), 1)
        self.assertFalse((runtime / "runs" / "_coordinator.json").exists())


if __name__ == "__main__":
    unittest.main()
