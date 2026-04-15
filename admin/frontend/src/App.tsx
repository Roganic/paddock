import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

// ==================== V2 类型定义 ====================

type FlowConfig = {
  scope_level: string;
  max_commits_per_session: number;
  max_minutes_per_session: number;
  max_parallel_sessions: number;
};

type Objective = {
  id: string;
  project_id: string;
  phase_id?: string;
  worker_id?: string;
  title: string;
  description: string;
  acceptance_criteria: string[];
  path_scope?: string[];
  depends_on?: string[];
  context_refs?: string[];
  status: "todo" | "ready" | "active" | "needs_review" | "done" | "failed" | "paused" | "merged";
  priority?: number;
  session_budget?: FlowConfig;
  outcome_summary?: string;
  branch?: string;
  worktree?: string;
  retry_count?: number;
  review_feedback?: string;
  human_prompt?: string;
};

type Checkpoint = {
  id: number;
  session_id: number;
  objective_id: string;
  commit_hash: string;
  commit_message?: string;
  files_changed?: string[];
  review_status: "pending" | "approved" | "rejected";
  review_note?: string;
  created_at: string;
};

type Session = {
  id: number;
  objective_id: string;
  project_id: string;
  agent_id?: string;
  status: "running" | "completed" | "failed" | "timeout" | "cancelled";
  pid?: number;
  budget?: { max_commits: number; max_minutes: number };
  prompt?: string;
  log_file?: string;
  started_at: string;
  finished_at?: string;
  outcome?: string;
  error_message?: string;
  checkpoint_count?: number;
};

type Event = {
  type: string;
  timestamp: string;
  payload?: Record<string, unknown>;
};

type AgentConfig = {
  id: string;
  name: string;
  cli_command: string;
  command_template: string;
  description?: string;
  supported_features?: string[];
  enabled: boolean;
  icon?: string;
  color?: string;
  env?: Record<string, string>;
};

type WorkerStrategy = {
  mode: "fixed" | "auto";
  fixed_agent: string;
  agent_priority: string[];
  content_rules: unknown[];
};

type Worker = {
  id: string;
  name: string;
  description?: string;
  role_type?: string;
  icon?: string;
  color?: string;
  strategy?: WorkerStrategy;
  // DB flat fields (fallback)
  strategy_mode?: string;
  strategy_fixed_agent?: string;
};

type Goal = {
  id: string;
  title: string;
  description?: string;
  status?: string;
};

type Milestone = {
  id: string;
  goal_id: string;
  title: string;
  description?: string;
  status?: string;
  sort_order?: number;
};

type Phase = {
  id: string;
  milestone_id: string;
  title: string;
  description?: string;
  status?: string;
  sort_order?: number;
};

type V2Snapshot = {
  project: {
    id: string;
    name: string;
    repo_root: string;
    worktrees_root: string;
  };
  goal: Goal | null;
  milestone: Milestone | null;
  phase: Phase | null;
  flow_config: FlowConfig;
  objectives: {
    summary: Record<string, number>;
    items: Objective[];
  };
  sessions: {
    active: Session[];
    recent: Session[];
  };
  pipeline_state: string;
  events: Event[];
};

type Project = {
  id: string;
  name: string;
  repo_root: string;
  worktrees_root: string;
  enabled?: boolean;
};

// ==================== 常量 ====================

const API_BASE = "";
const DISPLAY_TIME_ZONE = "Asia/Shanghai";

type Tab = "overview" | "objectives" | "sessions" | "agents" | "goals";

const OBJ_STATUS_ORDER: Objective["status"][] = ["todo", "ready", "active", "needs_review", "done", "failed", "paused", "merged"];

const STATUS_LABELS: Record<string, string> = {
  todo: "待规划",
  ready: "就绪",
  active: "进行中",
  needs_review: "待人工审查",
  done: "已完成",
  failed: "失败",
  paused: "暂停",
  running: "运行中",
  completed: "已完成",
  timeout: "超时",
  cancelled: "已取消",
  idle: "空闲",
  queued: "排队中",
  waiting: "等待中",
};

const EVENT_LABELS: Record<string, string> = {
  session_started: "Session 启动",
  session_completed: "Session 完成",
  session_timeout: "Session 超时",
  objective_ready: "Objective 就绪",
  objective_done: "Objective 完成",
  objective_merged: "Objective 合并",
  objective_needs_human_review: "需人工审查",
  objective_failed: "Objective 失败",
  plan_applied: "计划已应用",
  planner_started: "Planner 启动",
  planner_finished: "Planner 完成",
  coordinator_started: "Coordinator 启动",
  coordinator_finished: "Coordinator 完成",
  task_started: "任务启动",
  task_finished: "任务完成",
  task_merged: "任务合并",
  task_ready: "任务就绪",
};

// ==================== 工具函数 ====================

function statusLabel(status?: string) {
  return STATUS_LABELS[status ?? ""] ?? (status || "未知");
}

function eventLabel(type?: string) {
  return EVENT_LABELS[type ?? ""] ?? (type || "未知");
}

function formatTimestamp(value?: string) {
  if (!value) return "-";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: DISPLAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(parsed);
}

// ==================== 组件 ====================

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className={`tab-button ${active ? "active" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

// ---- Goals helpers ----
function nanoid6() {
  return Math.random().toString(36).slice(2, 8);
}

// id 编码进标题行尾（仅在内存中，不写入 DB）
const ID_COMMENT_RE = /\s*<!--\s*id:([a-zA-Z0-9_-]+)\s*-->\s*$/;

function goalsToMarkdown(
  goals: Goal[],
  milestones: Milestone[],
  phases: Phase[]
): string {
  if (!goals.length) return "# 新目标\n\n在此输入目标描述\n";
  let md = "";
  for (const g of goals) {
    // Embed id as comment so round-trip preserves identity
    md += `# ${g.title} <!-- id:${g.id} -->\n`;
    if (g.description) md += `\n${g.description}\n`;
    md += "\n";
    const gMilestones = milestones.filter((m) => m.goal_id === g.id);
    for (const m of gMilestones) {
      md += `## ${m.title} <!-- id:${m.id} -->\n`;
      if (m.description) md += `\n${m.description}\n`;
      md += "\n";
      const mPhases = phases.filter((p) => p.milestone_id === m.id);
      for (const p of mPhases) {
        md += `### ${p.title} <!-- id:${p.id} -->\n`;
        if (p.description) md += `\n${p.description}\n`;
        md += "\n";
      }
    }
  }
  return md.trimEnd() + "\n";
}

function parseMarkdownToGoals(
  md: string,
): { goals: Goal[]; milestones: Milestone[]; phases: Phase[] } {
  const goals: Goal[] = [];
  const milestones: Milestone[] = [];
  const phases: Phase[] = [];
  let curGoal: Goal | null = null;
  let curMilestone: Milestone | null = null;
  const descLines: string[] = [];

  // Extract id from comment and strip it from title
  const extractIdAndTitle = (raw: string): { title: string; id: string } => {
    const match = raw.match(ID_COMMENT_RE);
    if (match) {
      return { title: raw.replace(ID_COMMENT_RE, "").trim(), id: match[1] };
    }
    return { title: raw.trim(), id: nanoid6() };
  };

  const flush = (level: number) => {
    const desc = descLines.join("\n").trim();
    if (level <= 1 && curGoal) { if (desc) curGoal.description = desc; }
    if (level <= 2 && curMilestone) { if (desc) curMilestone.description = desc; }
    descLines.length = 0;
  };

  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("### ")) {
      flush(3);
      const { title, id } = extractIdAndTitle(line.slice(4));
      if (!title || !curMilestone) continue;
      phases.push({ id, milestone_id: curMilestone.id, title });
    } else if (line.startsWith("## ")) {
      flush(2);
      const { title, id } = extractIdAndTitle(line.slice(3));
      if (!title || !curGoal) continue;
      curMilestone = { id, goal_id: curGoal.id, title };
      milestones.push(curMilestone);
    } else if (line.startsWith("# ")) {
      flush(1);
      const { title, id } = extractIdAndTitle(line.slice(2));
      if (!title) continue;
      curGoal = { id, title };
      curMilestone = null;
      goals.push(curGoal);
    } else {
      descLines.push(line);
    }
  }
  flush(1);
  return { goals, milestones, phases };
}

function GoalsPanel({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  type GoalsData = {
    goal: Goal | null;
    milestone: Milestone | null;
    phase: Phase | null;
    all_goals: Goal[];
    all_milestones: Milestone[];
    all_phases: Phase[];
  };
  const [goalsData, setGoalsData] = useState<GoalsData | null>(null);
  const [phaseChecks, setPhaseChecks] = useState<{
    phase_id: string | null;
    phase_title?: string;
    checks: Array<{ id: number; description: string; status: string; last_output?: string }>;
    summary: { passed: number; total: number };
  } | null>(null);
  // editMode: "form" | "markdown"
  const [editMode, setEditMode] = useState<"none" | "form" | "markdown">("none");
  const [mdText, setMdText] = useState("");
  const [mdError, setMdError] = useState("");
  // form-level inline editing target
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [editingMilestoneId, setEditingMilestoneId] = useState<string | null>(null);
  const [editingPhaseId, setEditingPhaseId] = useState<string | null>(null);

  const loadGoals = () => {
    if (!projectId) return;
    fetch(`${API_BASE}/api/v2/projects/${projectId}/phase-checks`)
      .then((r) => r.json())
      .then((json) => setPhaseChecks(json))
      .catch(() => {});
    fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`)
      .then((r) => r.json())
      .then((json) => setGoalsData(json))
      .catch((err) => console.error(err));
  };

  useEffect(() => { loadGoals(); }, [projectId]);

  const saveAll = async (payload: { goal?: Goal | null; milestone?: Milestone | null; phase?: Phase | null }) => {
    await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    loadGoals();
    onSaved();
  };

  // ---- Markdown mode ----
  const enterMarkdown = () => {
    if (!goalsData) return;
    setMdText(goalsToMarkdown(goalsData.all_goals, goalsData.all_milestones, goalsData.all_phases));
    setMdError("");
    setEditMode("markdown");
  };

  const saveMarkdown = async () => {
    setMdError("");
    let parsed: ReturnType<typeof parseMarkdownToGoals>;
    try {
      parsed = parseMarkdownToGoals(mdText);
    } catch (e) {
      setMdError("解析失败：" + String(e));
      return;
    }
    if (!parsed.goals.length) {
      setMdError("至少需要一个 # 一级标题作为目标");
      return;
    }
    // Save all goals/milestones/phases sequentially
    try {
      for (const g of parsed.goals) {
        await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ goal: { ...g, project_id: projectId, status: g.status || "active" } }),
        });
      }
      for (const m of parsed.milestones) {
        await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ milestone: { ...m, project_id: projectId, status: m.status || "active" } }),
        });
      }
      for (const p of parsed.phases) {
        await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phase: { ...p, project_id: projectId, status: p.status || "active" } }),
        });
      }
      setEditMode("none");
      loadGoals();
      onSaved();
    } catch (e) {
      setMdError("保存失败：" + String(e));
    }
  };

  // ---- Quick inline add ----
  const addGoal = async () => {
    const title = prompt("新目标名称：");
    if (!title) return;
    const g: Goal = { id: nanoid6(), title, status: "active" };
    await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal: { ...g, project_id: projectId } }),
    });
    loadGoals();
  };

  const addMilestone = async (goalId: string) => {
    const title = prompt("新里程碑名称：");
    if (!title) return;
    const m: Milestone = { id: nanoid6(), goal_id: goalId, title, status: "active" };
    await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestone: { ...m, project_id: projectId } }),
    });
    loadGoals();
  };

  const addPhase = async (milestoneId: string) => {
    const title = prompt("新阶段名称：");
    if (!title) return;
    const p: Phase = { id: nanoid6(), milestone_id: milestoneId, title, status: "active" };
    await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phase: { ...p, project_id: projectId } }),
    });
    loadGoals();
  };

  const updateStatus = async (type: "goal" | "milestone" | "phase", id: string, status: string) => {
    await fetch(`${API_BASE}/api/v2/goals/${type}/${id}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    loadGoals();
    onSaved();
  };

  if (!goalsData) return <section className="panel">Loading goals…</section>;

  const { all_goals, all_milestones, all_phases } = goalsData;

  // ---- Markdown edit mode ----
  if (editMode === "markdown") {
    return (
      <section className="panel">
        <div className="panel-head">
          <h2>目标管理 · Markdown 编辑</h2>
          <div className="header-actions">
            <button className="btn btn-primary btn-sm" onClick={saveMarkdown}>保存</button>
            <button className="btn btn-secondary btn-sm" onClick={() => setEditMode("none")}>取消</button>
          </div>
        </div>
        <div className="goals-md-hint">
          格式：<code># 目标</code> → <code>## 里程碑</code> → <code>### 阶段</code>，标题下方可写描述
        </div>
        {mdError && <div className="goals-md-error">{mdError}</div>}
        <textarea
          className="goals-md-editor"
          value={mdText}
          onChange={(e) => setMdText(e.target.value)}
          spellCheck={false}
        />
      </section>
    );
  }

  // ---- Normal view ----
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>目标管理</h2>
        <div className="header-actions">
          <button className="btn btn-secondary btn-sm" onClick={enterMarkdown}>Markdown 编辑</button>
          <button className="btn btn-primary btn-sm" onClick={addGoal}>+ 目标</button>
        </div>
      </div>

      {all_goals.length === 0 && (
        <div className="goals-empty">暂无目标，点击「+ 目标」新建</div>
      )}

      <div className="goals-tree">
        {all_goals.map((g) => {
          const gMilestones = all_milestones.filter((m) => m.goal_id === g.id);
          const isEditingGoal = editingGoalId === g.id;
          return (
            <div key={g.id} className="goals-goal-block">
              {/* Goal row */}
              <div className="goals-row goals-row-goal">
                <span className="goals-icon">🎯</span>
                {isEditingGoal ? (
                  <input
                    className="goals-inline-input"
                    defaultValue={g.title}
                    autoFocus
                    onBlur={(e) => {
                      const title = e.target.value.trim();
                      if (title && title !== g.title) {
                        saveAll({ goal: { ...g, title } });
                      }
                      setEditingGoalId(null);
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditingGoalId(null); }}
                  />
                ) : (
                  <span className="goals-title goals-title-goal" onDoubleClick={() => setEditingGoalId(g.id)}>{g.title}</span>
                )}
                <span className={`status-badge ${g.status || "active"}`}>
                  {g.status === "completed" ? "已完成" : g.status === "todo" ? "待开始" : "进行中"}
                </span>
                {g.status !== "completed" ? (
                  <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("goal", g.id, "completed")}>✓ 完成</button>
                ) : (
                  <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("goal", g.id, "active")}>↩ 激活</button>
                )}
                <button className="btn btn-xs btn-secondary" onClick={() => addMilestone(g.id)}>+ 里程碑</button>
              </div>

              {/* Milestones */}
              <div className="goals-milestones">
                {gMilestones.map((m) => {
                  const mPhases = all_phases.filter((p) => p.milestone_id === m.id);
                  const isEditingM = editingMilestoneId === m.id;
                  return (
                    <div key={m.id} className="goals-milestone-block">
                      <div className="goals-row goals-row-milestone">
                        <span className="goals-icon">🏁</span>
                        {isEditingM ? (
                          <input
                            className="goals-inline-input"
                            defaultValue={m.title}
                            autoFocus
                            onBlur={(e) => {
                              const title = e.target.value.trim();
                              if (title && title !== m.title) saveAll({ milestone: { ...m, title } });
                              setEditingMilestoneId(null);
                            }}
                            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditingMilestoneId(null); }}
                          />
                        ) : (
                          <span className="goals-title goals-title-milestone" onDoubleClick={() => setEditingMilestoneId(m.id)}>{m.title}</span>
                        )}
                        <span className={`status-badge ${m.status || "active"}`}>
                          {m.status === "completed" ? "已完成" : m.status === "todo" ? "待开始" : "进行中"}
                        </span>
                        {m.status !== "completed" ? (
                          <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("milestone", m.id, "completed")}>✓ 完成</button>
                        ) : (
                          <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("milestone", m.id, "active")}>↩ 激活</button>
                        )}
                        <button className="btn btn-xs btn-secondary" onClick={() => addPhase(m.id)}>+ 阶段</button>
                      </div>

                      {/* Phases */}
                      <div className="goals-phases">
                        {mPhases.map((p) => {
                          const isEditingP = editingPhaseId === p.id;
                          return (
                            <div key={p.id} className="goals-row goals-row-phase">
                              <span className="goals-icon">📌</span>
                              {isEditingP ? (
                                <input
                                  className="goals-inline-input"
                                  defaultValue={p.title}
                                  autoFocus
                                  onBlur={(e) => {
                                    const title = e.target.value.trim();
                                    if (title && title !== p.title) saveAll({ phase: { ...p, title } });
                                    setEditingPhaseId(null);
                                  }}
                                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditingPhaseId(null); }}
                                />
                              ) : (
                                <span className="goals-title goals-title-phase" onDoubleClick={() => setEditingPhaseId(p.id)}>{p.title}</span>
                              )}
                              <span className={`status-badge ${p.status || "active"}`}>
                                {p.status === "completed" ? "已完成" : p.status === "todo" ? "待开始" : "进行中"}
                              </span>
                              {p.status !== "completed" ? (
                                <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("phase", p.id, "completed")}>✓ 完成</button>
                              ) : (
                                <button className="btn btn-xs btn-secondary" onClick={() => updateStatus("phase", p.id, "active")}>↩ 激活</button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Phase Checks */}
      {phaseChecks && phaseChecks.checks.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
              阶段验收检查 · {phaseChecks.phase_title}
            </h3>
            <span style={{
              fontSize: 12, fontWeight: 600, padding: "2px 8px", borderRadius: 10,
              background: phaseChecks.summary.passed === phaseChecks.summary.total
                ? "var(--success-light)" : "var(--warning-light)",
              color: phaseChecks.summary.passed === phaseChecks.summary.total
                ? "var(--success)" : "var(--warning)",
            }}>
              {phaseChecks.summary.passed}/{phaseChecks.summary.total} 通过
            </span>
            {phaseChecks.summary.passed === phaseChecks.summary.total && phaseChecks.summary.total > 0 && (
              <span style={{ fontSize: 12, color: "var(--success)", fontWeight: 600 }}>
                🎉 Phase 完成，将自动推进到下一阶段
              </span>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {phaseChecks.checks.map((c) => (
              <div key={c.id} style={{
                display: "flex", alignItems: "flex-start", gap: 8,
                padding: "8px 12px", borderRadius: "var(--radius-sm)",
                background: c.status === "passed" ? "var(--success-light)"
                  : c.status === "failed" ? "var(--danger-light)" : "var(--bg-soft)",
                border: `1px solid ${c.status === "passed" ? "var(--success)"
                  : c.status === "failed" ? "var(--danger)" : "var(--border)"}`,
                fontSize: 13,
              }}>
                <span style={{ flexShrink: 0, fontSize: 16 }}>
                  {c.status === "passed" ? "✅" : c.status === "failed" ? "❌" : "⏳"}
                </span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 500 }}>{c.description}</div>
                  {c.last_output && c.status === "failed" && (
                    <div style={{ fontSize: 11, color: "var(--danger)", marginTop: 2, fontFamily: "monospace" }}>
                      {c.last_output.slice(0, 150)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function AgentConfigPanel({ onRefresh }: { onRefresh: () => void }) {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [healthData, setHealthData] = useState<{ config: AgentConfig; health: { status: string; message: string; latency_ms: number; version: string } }[]>([]);
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthStatus, setHealthStatus] = useState<"idle" | "checking" | "done" | "error">("idle");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<AgentConfig | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newAgent, setNewAgent] = useState<Partial<AgentConfig>>({ enabled: true, cli_command: "claude", command_template: "claude -p {prompt_file}" });

  const load = async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const [aRes, wRes] = await Promise.all([
        fetch(`${API_BASE}/api/v2/agents`),
        fetch(`${API_BASE}/api/v2/workers`),
      ]);
      const aJson = await aRes.json();
      const wJson = await wRes.json();
      setAgents(aJson.agents || []);
      setWorkers(wJson.workers || []);
    } catch (e) {
      console.error(e);
    } finally {
      if (showSpinner) setLoading(false);
    }
  };

  const checkHealth = async () => {
    if (healthChecking) return;
    setHealthChecking(true);
    setHealthStatus("checking");
    setHealthData([]);
    // Check each agent individually so UI updates as each one completes
    const results: typeof healthData = [];
    for (const agent of agents) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 35000);
        const res = await fetch(`${API_BASE}/api/v2/agents/${agent.id}/check`, {
          method: "POST",
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        const json = await res.json();
        results.push({
          config: agent,
          health: {
            status: json.result?.status ?? "error",
            message: json.result?.message ?? "",
            latency_ms: json.result?.latency_ms ?? 0,
            version: "",
          },
        });
      } catch (e) {
        results.push({
          config: agent,
          health: {
            status: "error",
            message: (e as Error).name === "AbortError" ? "timeout (35s)" : String(e),
            latency_ms: 0,
            version: "",
          },
        });
      }
      // Update UI after each agent completes
      setHealthData([...results]);
    }
    setHealthStatus("done");
    setHealthChecking(false);
  };

  const saveAgent = async (agent: AgentConfig) => {
    try {
      await fetch(`${API_BASE}/api/v2/agents/${agent.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(agent),
      });
      setEditing(null);
      await load();
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const createAgent = async () => {
    if (!newAgent.id || !newAgent.name) return;
    try {
      await fetch(`${API_BASE}/api/v2/agents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newAgent),
      });
      setShowAdd(false);
      setNewAgent({ enabled: true, cli_command: "claude", command_template: "claude -p {prompt_file}" });
      await load();
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const deleteAgent = async (id: string) => {
    if (!confirm(`确定删除 Agent ${id}？`)) return;
    try {
      await fetch(`${API_BASE}/api/v2/agents/${id}`, { method: "DELETE" });
      await load();
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const deleteWorker = async (id: string) => {
    if (!confirm(`确定删除 Worker ${id}？`)) return;
    try {
      await fetch(`${API_BASE}/api/v2/workers/${id}`, { method: "DELETE" });
      await load(false);
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const updateWorkerStrategy = async (worker: Worker, strategy: WorkerStrategy) => {
    // Optimistic update — apply immediately, no spinner
    setWorkers(prev => prev.map(w => w.id === worker.id ? { ...w, strategy } : w));
    try {
      const res = await fetch(`${API_BASE}/api/v2/workers/${worker.id}/strategy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(strategy),
      });
      const json = await res.json();
      // Update only this worker from server response (avoid full reload)
      if (json.worker) {
        setWorkers(prev => prev.map(w => w.id === worker.id ? json.worker : w));
      }
    } catch (e) {
      console.error(e);
      // Revert on error by reloading
      load(false);
    }
  };

  useEffect(() => {
    load(true);
  }, []);

  if (loading) return <section className="panel">Loading agents…</section>;

  return (
    <div className="agent-config-panel">
      <section className="panel">
        <div className="panel-head">
          <h2>Agents ({agents.length})</h2>
          <div className="header-actions">
            <button
              className="btn btn-secondary btn-sm"
              onClick={checkHealth}
              disabled={healthChecking}
            >
              {healthChecking ? "⏳ 检查中…" : "健康检查"}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => setShowAdd(true)}>+ 新增</button>
            <button className="btn btn-secondary btn-sm" onClick={() => load(false)}>刷新</button>
          </div>
        </div>
        {healthStatus !== "idle" && (
          <div style={{
            padding: "6px 12px",
            marginBottom: 8,
            borderRadius: "var(--radius-sm)",
            fontSize: 12,
            background: healthStatus === "checking" ? "var(--primary-light)"
              : healthStatus === "done" ? "var(--success-light)"
              : "var(--danger-light)",
            color: healthStatus === "checking" ? "var(--primary-dark)"
              : healthStatus === "done" ? "var(--success)"
              : "var(--danger)",
          }}>
            {healthStatus === "checking" && `⏳ 检查中… (${healthData.length}/${agents.length}) 每个约 10-30 秒`}
            {healthStatus === "done" && `✅ 检查完成 — ${healthData.filter(h => h.health.status === "ok").length}/${healthData.length} 个正常`}
            {healthStatus === "error" && "❌ 检查请求失败，请查看控制台"}
          </div>
        )}
        <div className="agent-list">
          {agents.map((agent) => {
            const health = healthData.find((h) => h.config.id === agent.id)?.health;
            return (
              <div key={agent.id} className={`agent-card ${agent.enabled ? "enabled" : "disabled"}`}>
                <div className="agent-header">
                  <span className="agent-icon">{agent.icon || "🤖"}</span>
                  <div className="agent-info">
                    <strong>{agent.name}</strong>
                    <span className="agent-type">{agent.id}</span>
                  </div>
                  <div className="agent-actions">
                    <button className="btn btn-sm" onClick={() => setEditing(agent)}>编辑</button>
                    <button className="btn btn-danger btn-sm" onClick={() => deleteAgent(agent.id)}>删除</button>
                  </div>
                </div>
                <div className="agent-desc">{agent.description || "-"}</div>
                <div className="agent-status">
                  <span>命令: <code>{agent.cli_command}</code></span>
                  {health && (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
                      <span className={`health-badge ${health.status}`}>
                        {health.status} {health.latency_ms > 0 ? `(${Math.round(health.latency_ms)}ms)` : ""}
                      </span>
                      {health.message && health.status !== "ok" && (
                        <span style={{ fontSize: 11, color: "var(--danger)", maxWidth: 200, textAlign: "right", wordBreak: "break-all" }}>
                          {health.message}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Workers ({workers.length})</h2></div>
        <div className="agent-list">
          {workers.map((worker) => (
            <div key={worker.id} className="agent-card">
              <div className="agent-header">
                <span className="agent-icon">{worker.icon || "👤"}</span>
                <div className="agent-info">
                  <strong>{worker.name}</strong>
                  <span className="agent-type">{worker.id}</span>
                </div>
                <div className="agent-actions">
                  <button className="btn btn-danger btn-sm" onClick={() => deleteWorker(worker.id)}>删除</button>
                </div>
              </div>
              <div className="agent-desc">{worker.description || "-"}</div>
              <div className="config-table">
                <div className="form-group">
                  <label>策略模式</label>
                  <select
                    value={worker.strategy?.mode || worker.strategy_mode || "fixed"}
                    onChange={(e) =>
                      updateWorkerStrategy(worker, {
                        mode: e.target.value as "fixed" | "auto",
                        fixed_agent: worker.strategy?.fixed_agent || worker.strategy_fixed_agent || "",
                        agent_priority: worker.strategy?.agent_priority || [],
                        content_rules: worker.strategy?.content_rules || [],
                      })
                    }
                  >
                    <option value="fixed">固定 Agent</option>
                    <option value="auto">自动选择</option>
                  </select>
                </div>
                {(worker.strategy?.mode || worker.strategy_mode || "fixed") === "fixed" && (
                  <div className="form-group">
                    <label>固定 Agent</label>
                    <select
                      value={worker.strategy?.fixed_agent || worker.strategy_fixed_agent || ""}
                      onChange={(e) =>
                        updateWorkerStrategy(worker, {
                          mode: "fixed",
                          fixed_agent: e.target.value,
                          agent_priority: worker.strategy?.agent_priority || [],
                          content_rules: worker.strategy?.content_rules || [],
                        })
                      }
                    >
                      <option value="">— 选择 Agent —</option>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>{a.name} ({a.id})</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {editing && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>编辑 Agent</h3>
            <div className="form-group">
              <label>名称</label>
              <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div className="form-group">
              <label>CLI 命令</label>
              <input value={editing.cli_command} onChange={(e) => setEditing({ ...editing, cli_command: e.target.value })} />
            </div>
            <div className="form-group">
              <label>命令模板</label>
              <input value={editing.command_template} onChange={(e) => setEditing({ ...editing, command_template: e.target.value })} />
            </div>
            {/--model\s+(\S+)/.test(editing.command_template) && (
              <div className="form-group">
                <label>模型（快捷修改 --model 参数）</label>
                <input
                  value={editing.command_template.match(/--model\s+(\S+)/)?.[1] ?? ""}
                  placeholder="如 claude-sonnet-4-6 / claude-haiku-4-5-20251001"
                  onChange={(e) => setEditing({
                    ...editing,
                    command_template: editing.command_template.replace(/--model\s+\S+/, `--model ${e.target.value}`)
                  })}
                />
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  claude/mc: opus-4-6 · sonnet-4-6 · haiku-4-5-20251001 &nbsp;|&nbsp; codex: o3 · o4-mini
                </div>
              </div>
            )}
            <div className="form-group">
              <label>描述</label>
              <input value={editing.description || ""} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="checkbox-label">
                <input type="checkbox" checked={editing.enabled} onChange={(e) => setEditing({ ...editing, enabled: e.target.checked })} />
                启用
              </label>
            </div>
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={() => saveAgent(editing)}>保存</button>
              <button className="btn btn-secondary" onClick={() => setEditing(null)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {showAdd && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>新增 Agent</h3>
            <div className="form-group">
              <label>ID</label>
              <input value={newAgent.id || ""} onChange={(e) => setNewAgent({ ...newAgent, id: e.target.value })} />
            </div>
            <div className="form-group">
              <label>名称</label>
              <input value={newAgent.name || ""} onChange={(e) => setNewAgent({ ...newAgent, name: e.target.value })} />
            </div>
            <div className="form-group">
              <label>CLI 命令</label>
              <input value={newAgent.cli_command || ""} onChange={(e) => setNewAgent({ ...newAgent, cli_command: e.target.value })} />
            </div>
            <div className="form-group">
              <label>命令模板</label>
              <input value={newAgent.command_template || ""} onChange={(e) => setNewAgent({ ...newAgent, command_template: e.target.value })} />
            </div>
            {/--model\s+(\S+)/.test(newAgent.command_template || "") && (
              <div className="form-group">
                <label>模型（快捷修改 --model 参数）</label>
                <input
                  value={(newAgent.command_template || "").match(/--model\s+(\S+)/)?.[1] ?? ""}
                  placeholder="如 claude-sonnet-4-6"
                  onChange={(e) => setNewAgent({
                    ...newAgent,
                    command_template: (newAgent.command_template || "").replace(/--model\s+\S+/, `--model ${e.target.value}`)
                  })}
                />
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  claude/mc: opus-4-6 · sonnet-4-6 · haiku-4-5-20251001
                </div>
              </div>
            )}
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={createAgent}>创建</button>
              <button className="btn btn-secondary" onClick={() => setShowAdd(false)}>取消</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==================== 自定义项目选择器 ====================

function ProjectSelect({
  projects,
  value,
  onChange,
}: {
  projects: Project[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = projects.find((p) => p.id === value);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div className="proj-select" ref={ref}>
      <button
        className="proj-select-trigger"
        onClick={() => setOpen((o) => !o)}
        type="button"
      >
        <span>{current?.name ?? "选择项目"}</span>
        <span className="proj-select-arrow">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="proj-select-menu">
          {projects.map((p) => (
            <div
              key={p.id}
              className={`proj-select-item ${p.id === value ? "selected" : ""}`}
              onClick={() => { onChange(p.id); setOpen(false); }}
            >
              {p.name}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ==================== App ====================

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState<string>("");
  const [data, setData] = useState<V2Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [sessionLog, setSessionLog] = useState<{ session: Session; log: string } | null>(null);
  const [objectiveLog, setObjectiveLog] = useState<{ objectiveId: string; log: string } | null>(null);

  // Load projects list
  useEffect(() => {
    fetch(`${API_BASE}/api/v2/projects`)
      .then((r) => r.json())
      .then((json) => {
        const list = (json.projects || []) as Project[];
        setProjects(list);
        if (list.length > 0 && !selectedProject) {
          setSelectedProject(list[0].id);
        }
      })
      .catch((err) => setError(String(err)));
  }, []);

  // Load snapshot for selected project
  useEffect(() => {
    if (!selectedProject) return;
    let cancelled = false;

    const load = async (showLoading = false) => {
      try {
        if (showLoading) setLoading(true);
        const res = await fetch(`${API_BASE}/api/v2/projects/${selectedProject}/snapshot`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as V2Snapshot;
        if (!cancelled) {
          setData(json);
          setError(null);
          if (showLoading) setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          if (showLoading) setLoading(false);
        }
      }
    };

    load(true);
    const timer = setInterval(() => load(false), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selectedProject]);

  const refreshData = () => {
    if (!selectedProject) return;
    setLoading(true);
    fetch(`${API_BASE}/api/v2/projects/${selectedProject}/snapshot`)
      .then((r) => r.json())
      .then((json) => {
        setData(json as V2Snapshot);
        setLoading(false);
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  };

  const [showAddProject, setShowAddProject] = useState(false);
  const [newProject, setNewProject] = useState<{ id: string; name: string; repo_root: string; worktrees_root: string }>({
    id: "", name: "", repo_root: "", worktrees_root: "",
  });

  const deleteProject = async (projectId: string) => {
    if (!confirm(`确定删除项目 "${projectId}"？此操作不可撤销。`)) return;
    try {
      const res = await fetch(`${API_BASE}/api/v2/projects/${projectId}`, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`删除失败: ${(err as any).detail || res.status}`);
        return;
      }
      const listRes = await fetch(`${API_BASE}/api/v2/projects`);
      const json = await listRes.json();
      const list = (json.projects || []) as Project[];
      setProjects(list);
      if (selectedProject === projectId) {
        setSelectedProject(list.length > 0 ? list[0].id : "");
      }
    } catch (e) {
      alert("删除失败");
    }
  };

  const createProject = async () => {
    if (!newProject.id || !newProject.name) {
      alert("请填写项目 ID 和名称");
      return;
    }
    try {
      const payload = {
        ...newProject,
        integrator_only_patterns: [],
        max_parallel_sessions: 2,
        session_defaults: { scope_level: "medium", max_commits_per_session: 5, max_minutes_per_session: 30 },
        enabled: true,
      };
      const createRes = await fetch(`${API_BASE}/api/v2/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!createRes.ok) {
        const err = await createRes.json().catch(() => ({}));
        alert(`创建失败: ${(err as any).detail || createRes.status}`);
        return;
      }
      setShowAddProject(false);
      setNewProject({ id: "", name: "", repo_root: "", worktrees_root: "" });
      // Refresh project list
      const res = await fetch(`${API_BASE}/api/v2/projects`);
      const json = await res.json();
      const list = (json.projects || []) as Project[];
      setProjects(list);
      setSelectedProject(payload.id);
    } catch (e) {
      alert("创建项目失败");
    }
  };

  const groupedObjectives = useMemo(() => {
    const map = new Map<Objective["status"], Objective[]>();
    OBJ_STATUS_ORDER.forEach((s) => map.set(s, []));
    for (const obj of data?.objectives.items ?? []) {
      if (!map.has(obj.status)) map.set(obj.status, []);
      map.get(obj.status)!.push(obj);
    }
    return map;
  }, [data]);

  const viewSessionLog = async (session: Session) => {
    try {
      const res = await fetch(`${API_BASE}/api/v2/sessions/${session.id}/log?tail=300`);
      const json = await res.json();
      setSessionLog({ session, log: json.log || "" });
    } catch (e) {
      alert("无法读取日志");
    }
  };

  const viewObjectiveLog = async (objectiveId: string) => {
    try {
      // Find latest session for this objective from data
      const sessions = [...(data?.sessions.active ?? []), ...(data?.sessions.recent ?? [])];
      const session = sessions.find(s => s.objective_id === objectiveId);
      if (!session) {
        setObjectiveLog({ objectiveId, log: "(暂无 Session 记录)" });
        return;
      }
      const res = await fetch(`${API_BASE}/api/v2/sessions/${session.id}/log?tail=200`);
      const json = await res.json();
      setObjectiveLog({ objectiveId, log: json.log || "(无日志内容)" });
    } catch (e) {
      setObjectiveLog({ objectiveId, log: `(读取失败: ${String(e)})` });
    }
  };

  const [reviewModal, setReviewModal] = useState<{ obj: Objective } | null>(null);
  const [reviewPrompt, setReviewPrompt] = useState("");

  const overrideObjective = async (objectiveId: string, note: string) => {
    await fetch(`${API_BASE}/api/v2/objectives/${objectiveId}/override`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note }),
    });
    setReviewModal(null);
    refreshData();
  };

  const retryObjective = async (objectiveId: string, humanPrompt: string) => {
    await fetch(`${API_BASE}/api/v2/objectives/${objectiveId}/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ human_prompt: humanPrompt }),
    });
    setReviewModal(null);
    setReviewPrompt("");
    refreshData();
  };

  const skipObjective = async (objectiveId: string) => {
    if (!confirm("确定跳过此 Objective？将标记为失败。")) return;
    await fetch(`${API_BASE}/api/v2/objectives/${objectiveId}/skip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Skipped by human" }),
    });
    setReviewModal(null);
    refreshData();
  };

  const cancelSession = async (sessionId: number) => {
    if (!confirm("确定取消此 Session？")) return;
    try {
      await fetch(`${API_BASE}/api/v2/sessions/${sessionId}/cancel`, { method: "POST" });
      refreshData();
    } catch (e) {
      alert("取消失败");
    }
  };

  type PlannerRun = {
    id: number;
    status: string;
    pid?: number;
    objective?: string;
    error_message?: string;
    started_at: string;
    finished_at?: string;
    applied_at?: string;
  };
  const [latestPlannerRun, setLatestPlannerRun] = useState<PlannerRun | null>(null);
  const [plannerTriggering, setPlannerTriggering] = useState(false);
  const [allAgents, setAllAgents] = useState<AgentConfig[]>([]);
  const [plannerAgentId, setPlannerAgentId] = useState<string>("");
  const [supervisorRunning, setSupervisorRunning] = useState(false);
  const [supervisorPid, setSupervisorPid] = useState<number | null>(null);
  const [showSupervisorLog, setShowSupervisorLog] = useState(false);
  const [supervisorLog, setSupervisorLog] = useState("");
  const [supervisorPollSeconds, setSupervisorPollSeconds] = useState(15);
  const [supervisorDurationMinutes, setSupervisorDurationMinutes] = useState(480);
  const [supervisorMaxParallel, setSupervisorMaxParallel] = useState(2);
  const [showPlannerLog, setShowPlannerLog] = useState(false);
  const [plannerLog, setPlannerLog] = useState("");
  const plannerLogTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Load agents list once
  useEffect(() => {
    fetch(`${API_BASE}/api/v2/agents`)
      .then(r => r.json())
      .then(j => setAllAgents(j.agents || []))
      .catch(() => {});
  }, []);

  // Load current flow-config (planner agent + max parallel)
  useEffect(() => {
    if (!selectedProject) return;
    fetch(`${API_BASE}/api/v2/projects/${selectedProject}/flow-config`)
      .then(r => r.json())
      .then(j => {
        if (j.planner_agent) setPlannerAgentId(j.planner_agent);
        if (j.max_parallel_sessions) setSupervisorMaxParallel(j.max_parallel_sessions);
      })
      .catch(() => {});
  }, [selectedProject]);

  // Poll planner runs + supervisor status every 3s
  useEffect(() => {
    if (!selectedProject) return;
    const poll = async () => {
      try {
        const [pRes, sRes] = await Promise.all([
          fetch(`${API_BASE}/api/v2/projects/${selectedProject}/planner-runs`),
          fetch(`${API_BASE}/api/v2/supervisor/status`),
        ]);
        const pJson = await pRes.json();
        const sJson = await sRes.json();
        const runs: PlannerRun[] = pJson.runs || [];
        setLatestPlannerRun(runs.length > 0 ? runs[0] : null);
        setSupervisorRunning(sJson.running ?? false);
        setSupervisorPid(sJson.pid ?? null);
      } catch { /* silent */ }
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => clearInterval(timer);
  }, [selectedProject]);

  const startSupervisor = async () => {
    try {
      // Persist max_parallel to project config first
      await fetch(`${API_BASE}/api/v2/projects/${selectedProject}/flow-config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ max_parallel_sessions: supervisorMaxParallel }),
      });
      const res = await fetch(`${API_BASE}/api/v2/supervisor/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: selectedProject,
          poll_seconds: supervisorPollSeconds,
          duration_minutes: supervisorDurationMinutes,
          max_parallel: supervisorMaxParallel,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setSupervisorRunning(true);
        setSupervisorPid(json.pid);
      }
    } catch (e) { alert("启动失败"); }
  };

  const stopSupervisor = async () => {
    if (!confirm("确定停止 Supervisor？")) return;
    try {
      await fetch(`${API_BASE}/api/v2/supervisor/stop`, { method: "POST" });
      setSupervisorRunning(false);
      setSupervisorPid(null);
    } catch (e) { alert("停止失败"); }
  };

  const viewSupervisorLog = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v2/supervisor/log?tail=200`);
      const json = await res.json();
      setSupervisorLog(json.log || "(空)");
      setShowSupervisorLog(true);
    } catch (e) { alert("读取日志失败"); }
  };

  const viewPlannerLog = async () => {
    const fetchLog = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/v2/planner/log?project=${selectedProject}&tail=300`);
        if (res.ok) {
          const json = await res.json();
          setPlannerLog(json.log || "(等待 agent 响应中…)");
        }
      } catch {
        setPlannerLog("(读取失败)");
      }
    };
    await fetchLog();
    setShowPlannerLog(true);
    if (plannerLogTimerRef.current) clearInterval(plannerLogTimerRef.current);
    plannerLogTimerRef.current = setInterval(fetchLog, 3000);
  };

  const closePlannerLog = () => {
    setShowPlannerLog(false);
    if (plannerLogTimerRef.current) { clearInterval(plannerLogTimerRef.current); plannerLogTimerRef.current = null; }
  };

  const triggerPlanner = async () => {
    if (!selectedProject || plannerTriggering) return;
    setPlannerTriggering(true);
    try {
      const res = await fetch(`${API_BASE}/api/v2/projects/${selectedProject}/planner/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(plannerAgentId ? { agent_id: plannerAgentId } : {}),
      });
      const json = await res.json();
      if (!res.ok) {
        alert(`触发失败：${json.detail || res.status}`);
      }
      // Immediately poll to show new run
      const r2 = await fetch(`${API_BASE}/api/v2/projects/${selectedProject}/planner-runs`);
      const j2 = await r2.json();
      setLatestPlannerRun((j2.runs || [])[0] ?? null);
    } catch (e) {
      alert(`网络错误：${String(e)}`);
    } finally {
      setPlannerTriggering(false);
    }
  };

  const renderOverview = () => (
    <div className="overview-layout">
      <section className="metrics-grid">
        {OBJ_STATUS_ORDER.map((status) => (
          <article key={status} className={`metric-card status-${status}`}>
            <span>{statusLabel(status)}</span>
            <strong>{data!.objectives.summary[status] ?? 0}</strong>
          </article>
        ))}
        <article className="metric-card status-meta">
          <span>活跃 Session</span>
          <strong>{data!.sessions.active.length}</strong>
        </article>
      </section>

      <section className="two-up">
        <article className="panel">
          <div className="panel-head">
            <h2>Pipeline</h2>
            <span>{statusLabel(data!.pipeline_state)}</span>
          </div>
          <div className="simple-list">
            <div className="info-row"><strong>项目</strong><span>{data!.project.name}</span></div>
            <div className="info-row"><strong>当前目标</strong><span>{data!.goal?.title || "-"}</span></div>
            <div className="info-row"><strong>当前里程碑</strong><span>{data!.milestone?.title || "-"}</span></div>
            <div className="info-row"><strong>当前阶段</strong><span>{data!.phase?.title || "-"}</span></div>
            <div className="info-row"><strong>Scope Level</strong><span>{data!.flow_config.scope_level}</span></div>
            <div className="info-row"><strong>并行度</strong><span>{data!.flow_config.max_parallel_sessions}</span></div>
          </div>
        </article>

        <article className="panel">
          <div className="panel-head">
            <h2>活跃 Session</h2>
            <span>{data!.sessions.active.length}</span>
          </div>
          <div className="runs-list">
            {data!.sessions.active.map((s) => (
              <div key={s.id} className="run-row">
                <div>
                  <strong>Session #{s.id}</strong>
                  <div className="muted">Objective: {s.objective_id}</div>
                  <div className="muted">Agent: {s.agent_id || "-"}</div>
                </div>
                <div className="run-status">{statusLabel(s.status)}</div>
              </div>
            ))}
            {data!.sessions.active.length === 0 && <div className="muted">无活跃 Session</div>}
          </div>
        </article>
      </section>

      <section className="three-up">
        <article className="panel panel-scroll">
          <div className="panel-head"><h2>时间线</h2><span>{data!.events.length} 条事件</span></div>
          <div className="timeline">
            {data!.events.slice().reverse().map((event, index) => {
              const p = event.payload as Record<string, unknown> | undefined;
              const objId = p?.objective_id as string | undefined;
              const sessionId = p?.session_id as number | undefined;
              const checkpointCount = p?.checkpoint_count as number | undefined;
              const reason = p?.reason as string | undefined;
              const pid = p?.pid as number | undefined;
              const agentId = p?.agent_id as string | undefined;
              const objectivesAdded = p?.objectives_added as number | undefined;

              return (
                <div key={`${event.timestamp}-${index}`} className="timeline-item">
                  <div className={`timeline-dot tl-${event.type.split("_")[0]}`} />
                  <div style={{ flex: 1 }}>
                    <div className="timeline-title">
                      <strong>{eventLabel(event.type)}</strong>
                      <span className="timeline-time">{formatTimestamp(event.timestamp)}</span>
                    </div>
                    <div className="timeline-detail">
                      {objId && <span className="tl-tag">📋 {objId}</span>}
                      {sessionId && <span className="tl-tag">🔗 Session #{sessionId}</span>}
                      {agentId && <span className="tl-tag">🤖 {agentId}</span>}
                      {checkpointCount !== undefined && <span className="tl-tag">✅ {checkpointCount} commits</span>}
                      {objectivesAdded !== undefined && <span className="tl-tag">➕ {objectivesAdded} objectives</span>}
                      {reason && <span className="tl-tag tl-warn">⚠ {reason}</span>}
                      {pid && <span className="tl-tag">PID {pid}</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </article>

        <article className="panel panel-scroll">
          <div className="panel-head"><h2>最近 Session</h2><span>{data!.sessions.recent.length}</span></div>
          <div className="runs-list">
            {data!.sessions.recent.map((s) => (
              <div key={s.id} className="run-row" onClick={() => viewSessionLog(s)} style={{ cursor: "pointer" }}>
                <div style={{ flex: 1 }}>
                  <strong>Session #{s.id}</strong>
                  <div className="muted">{s.objective_id}</div>
                  <div className="muted">{formatTimestamp(s.started_at)}</div>
                  {s.error_message && (
                    <div style={{ fontSize: 11, color: "var(--warning)", marginTop: 2 }}>
                      ⚠ {s.error_message.slice(0, 60)}
                    </div>
                  )}
                </div>
                <div className="run-status">{statusLabel(s.status)}</div>
              </div>
            ))}
          </div>
        </article>

        <article className="panel panel-scroll">
          <div className="panel-head"><h2>控制台</h2></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>

            {/* Supervisor */}
            <div className="ctrl-section">
              <div className="ctrl-section-head">
                <span>Supervisor</span>
                <span className={`ctrl-badge ${supervisorRunning ? "running" : "stopped"}`}>
                  {supervisorRunning ? `● 运行中 (PID ${supervisorPid})` : "○ 已停止"}
                </span>
              </div>
              {!supervisorRunning && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 6 }}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 2 }}>并发度</div>
                      <select value={supervisorMaxParallel}
                        onChange={e => setSupervisorMaxParallel(Number(e.target.value))}
                        style={{ width: "100%", padding: "3px 6px", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", fontSize: 12 }}>
                        {[1,2,3,4,5,6,8,10].map(n => <option key={n} value={n}>{n} 个并行</option>)}
                      </select>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 2 }}>轮询间隔(秒)</div>
                      <select value={supervisorPollSeconds}
                        onChange={e => setSupervisorPollSeconds(Number(e.target.value))}
                        style={{ width: "100%", padding: "3px 6px", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", fontSize: 12 }}>
                        {[5,10,15,30,60].map(n => <option key={n} value={n}>{n}s</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 2 }}>持续时间</div>
                    <select value={supervisorDurationMinutes}
                      onChange={e => setSupervisorDurationMinutes(Number(e.target.value))}
                      style={{ width: "100%", padding: "3px 6px", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", fontSize: 12 }}>
                      {[[60,"1小时"],[120,"2小时"],[240,"4小时"],[480,"8小时"],[720,"12小时"],[1440,"24小时"]].map(([v,l]) =>
                        <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                </div>
              )}
              <div style={{ display: "flex", gap: 6 }}>
                {!supervisorRunning ? (
                  <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={startSupervisor}>启动</button>
                ) : (
                  <button className="btn btn-danger btn-sm" style={{ flex: 1 }} onClick={stopSupervisor}>停止</button>
                )}
                <button className="btn btn-secondary btn-sm" onClick={viewSupervisorLog}>日志</button>
              </div>
            </div>

            {/* Planner */}
            <div className="ctrl-section">
              <div className="ctrl-section-head">
                <span>Planner</span>
                {latestPlannerRun && (
                  <span className={`ctrl-badge ${latestPlannerRun.status}`}>
                    {latestPlannerRun.status === "running" ? "⏳ 运行中" :
                     latestPlannerRun.status === "completed" ? "✅ 完成" :
                     latestPlannerRun.status === "failed" ? "❌ 失败" : latestPlannerRun.status}
                  </span>
                )}
              </div>
              <select
                value={plannerAgentId}
                onChange={(e) => setPlannerAgentId(e.target.value)}
                style={{ width: "100%", padding: "4px 8px", fontSize: 12, borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", marginBottom: 4 }}
              >
                <option value="">— 默认（第一个启用的）</option>
                {allAgents.filter(a => a.enabled).map(a => (
                  <option key={a.id} value={a.id}>{a.name} ({a.id})</option>
                ))}
              </select>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={triggerPlanner}
                  disabled={plannerTriggering || latestPlannerRun?.status === "running"}
                >
                  {plannerTriggering ? "启动中…" : "触发 Planner"}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={viewPlannerLog}>日志</button>
              </div>
              {latestPlannerRun && (() => {
                const isOldFailure = latestPlannerRun.status === "failed" &&
                  latestPlannerRun.started_at &&
                  (Date.now() - new Date(latestPlannerRun.started_at).getTime()) > 10 * 60 * 1000;
                return (
                  <div className="planner-run-detail" style={{ marginTop: 4, opacity: isOldFailure ? 0.6 : 1 }}>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      #{latestPlannerRun.id} · {formatTimestamp(latestPlannerRun.started_at)}
                      {isOldFailure && " (历史记录)"}
                    </span>
                    {latestPlannerRun.objective && <div>{latestPlannerRun.objective}</div>}
                    {latestPlannerRun.error_message && !isOldFailure && (
                      <div style={{ color: "var(--danger)", fontSize: 11 }}>{latestPlannerRun.error_message.slice(0, 80)}</div>
                    )}
                  </div>
                );
              })()}
            </div>

            <button className="btn btn-secondary btn-sm" style={{ width: "100%" }} onClick={refreshData}>刷新数据</button>
          </div>
        </article>
      </section>
    </div>
  );

  const renderObjectives = () => (
    <section className="kanban">
      {OBJ_STATUS_ORDER.map((status) => (
        <div key={status} className={`kanban-column ${status === "needs_review" ? "kanban-column-alert" : ""}`}>
          <div className="column-head">
            <h2>{statusLabel(status)}</h2>
            <span>{groupedObjectives.get(status)?.length ?? 0}</span>
          </div>
          <div className="column-body">
            {(groupedObjectives.get(status) ?? []).map((obj) => (
              <article key={obj.id} className="task-card">
                <div className="task-top">
                  <span className="task-id">{obj.id}</span>
                  <span className={`role-tag ${obj.worker_id || ""}`}>{obj.worker_id || "-"}</span>
                </div>
                <h3>{obj.title}</h3>
                <p className="muted">{obj.description.slice(0, 120)}{obj.description.length > 120 ? "..." : ""}</p>
                {obj.depends_on && obj.depends_on.length > 0 && (
                  <p className="deps">依赖：{obj.depends_on.join(", ")}</p>
                )}
                {obj.acceptance_criteria && obj.acceptance_criteria.length > 0 && (
                  <div className="acceptance-criteria">
                    <span className="criteria-count">{obj.acceptance_criteria.length} 条验收标准</span>
                  </div>
                )}
                <div style={{ marginTop: 8, display: "flex", gap: 6, justifyContent: "flex-end" }}>
                  <button className="btn btn-sm btn-secondary" onClick={() => viewObjectiveLog(obj.id)}>日志</button>
                  {(obj.status === "needs_review" || obj.status === "failed") && (
                    <button
                      className={`btn btn-sm ${obj.status === "failed" ? "btn-secondary" : "btn-primary"}`}
                      onClick={() => { setReviewModal({ obj }); setReviewPrompt(obj.human_prompt || ""); }}
                    >
                      {obj.status === "failed" ? "重试 / 跳过" : "审查"}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
      ))}
    </section>
  );

  const renderSessions = () => (
    <section className="panel">
      <div className="panel-head"><h2>Sessions</h2></div>
      <div className="runs-list">
        {data!.sessions.recent.map((s) => (
          <div key={s.id} className="run-row">
            <div style={{ flex: 1 }}>
              <strong>Session #{s.id}</strong>
              <div className="muted">Objective: {s.objective_id}</div>
              <div className="muted">Agent: {s.agent_id || "-"}</div>
              <div className="muted">{formatTimestamp(s.started_at)} {s.finished_at ? `-> ${formatTimestamp(s.finished_at)}` : ""}</div>
              {s.error_message && (
                <div style={{ fontSize: 11, color: "var(--warning)", marginTop: 2 }}>
                  ⚠ {s.error_message}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <div className="run-status">{statusLabel(s.status)}</div>
              <button className="btn btn-sm" onClick={() => viewSessionLog(s)}>日志</button>
              {s.status === "running" && (
                <button className="btn btn-danger btn-sm" onClick={() => cancelSession(s.id)}>取消</button>
              )}
            </div>
          </div>
        ))}
        {data!.sessions.recent.length === 0 && <div className="muted">无 Session 记录</div>}
      </div>
    </section>
  );

  return (
    <div className="admin-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">Paddock</p>
          <h1>Mission Control</h1>
          <p className="hero-copy">多 Agent 协作研发控制平面 · {data?.project?.name ?? "-"}</p>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <ProjectSelect
            projects={projects}
            value={selectedProject}
            onChange={setSelectedProject}
          />
          <button
            className="btn btn-primary"
            onClick={() => setShowAddProject(true)}
            title="新建项目"
            style={{ padding: "8px 14px" }}
          >+</button>
          {selectedProject && (
            <button
              onClick={() => deleteProject(selectedProject)}
              title="删除当前项目"
              style={{
                background: "rgba(239,68,68,0.2)",
                border: "1px solid rgba(239,68,68,0.5)",
                color: "white",
                borderRadius: "var(--radius)",
                padding: "8px 10px",
                cursor: "pointer",
                fontSize: 14,
                lineHeight: 1,
              }}
            >🗑</button>
          )}
          <div className="hero-panel">
            <div className="hero-stat"><span>Objectives</span><strong>{data?.objectives.items.length ?? 0}</strong></div>
            <div className="hero-stat"><span>Sessions</span><strong>{data?.sessions.recent.length ?? 0}</strong></div>
            <div className="hero-stat"><span>Events</span><strong>{data?.events.length ?? 0}</strong></div>
          </div>
        </div>
      </header>

      <nav className="tabs">
        <TabButton active={activeTab === "overview"} onClick={() => setActiveTab("overview")}>总览</TabButton>
        <TabButton active={activeTab === "objectives"} onClick={() => setActiveTab("objectives")}>Objectives</TabButton>
        <TabButton active={activeTab === "sessions"} onClick={() => setActiveTab("sessions")}>Sessions</TabButton>
        <TabButton active={activeTab === "agents"} onClick={() => setActiveTab("agents")}>Agents</TabButton>
        <TabButton active={activeTab === "goals"} onClick={() => setActiveTab("goals")}>Goals</TabButton>
      </nav>

      <main className="content">
        {loading && <section className="panel">Loading snapshot…</section>}
        {error && !loading && <section className="panel error">{error}</section>}
        {!loading && !error && data && (
          <>
            {activeTab === "overview" && renderOverview()}
            {activeTab === "objectives" && renderObjectives()}
            {activeTab === "sessions" && renderSessions()}
            {activeTab === "agents" && <AgentConfigPanel onRefresh={refreshData} />}
            {activeTab === "goals" && <GoalsPanel projectId={selectedProject} onSaved={refreshData} />}
          </>
        )}
      </main>

      {sessionLog && (
        <div className="modal-overlay" onClick={() => setSessionLog(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: "90%" }}>
            <h3>Session #{sessionLog.session.id} 日志</h3>
            <pre className="code-block" style={{ maxHeight: 500, overflow: "auto" }}>{sessionLog.log || "(无日志)"}</pre>
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setSessionLog(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {objectiveLog && (
        <div className="modal-overlay" onClick={() => setObjectiveLog(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: "90%" }}>
            <h3>Objective 日志：{objectiveLog.objectiveId}</h3>
            <pre className="code-block" style={{ maxHeight: 500, overflow: "auto" }}>{objectiveLog.log}</pre>
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setObjectiveLog(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {reviewModal && (
        <div className="modal-overlay" onClick={() => setReviewModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 700, width: "90%" }}>
            <h3>
              {reviewModal.obj.status === "failed" ? "❌ 任务失败" : "⚠️ 待人工审查"}：{reviewModal.obj.title}
            </h3>

            {reviewModal.obj.status === "failed" && !reviewModal.obj.review_feedback && (
              <div style={{ background: "var(--warning-light)", border: "1px solid var(--warning)", borderRadius: "var(--radius-sm)", padding: "10px 14px", marginBottom: 16, fontSize: 13 }}>
                <strong>失败原因：</strong> Agent 超时或未产生任何 commit（0 个 checkpoint）。
                可以重试，建议在补充指令里说明需要分步提交。
              </div>
            )}

            {reviewModal.obj.review_feedback && (
              <div style={{ background: "var(--danger-light)", border: "1px solid var(--danger)", borderRadius: "var(--radius-sm)", padding: "10px 14px", marginBottom: 16, fontSize: 13 }}>
                <strong>{reviewModal.obj.status === "failed" ? "失败原因" : "拒绝原因"}：</strong>
                <pre style={{ margin: "6px 0 0", fontSize: 12, whiteSpace: "pre-wrap" }}>{reviewModal.obj.review_feedback}</pre>
              </div>
            )}

            <div className="form-group">
              <label>给 Agent 的补充指令（可选，会注入到重试 prompt 里）</label>
              <textarea
                value={reviewPrompt}
                onChange={(e) => setReviewPrompt(e.target.value)}
                placeholder="例如：任务太大，请先只完成后端部分，分多次提交；或者：不要修改 scope 外的文件"
                style={{ width: "100%", minHeight: 80, padding: "8px 12px", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", fontSize: 13, resize: "vertical" }}
              />
            </div>

            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 16 }}>
              重试次数：{reviewModal.obj.retry_count ?? 0} 次 &nbsp;·&nbsp; 状态：{reviewModal.obj.status}
            </div>

            <div className="modal-actions">
              <button className="btn btn-primary" onClick={() => retryObjective(reviewModal.obj.id, reviewPrompt)}>
                🔄 重试{reviewPrompt ? "（带补充指令）" : ""}
              </button>
              {reviewModal.obj.status === "needs_review" && (
                <button className="btn btn-secondary" onClick={() => overrideObjective(reviewModal.obj.id, "Human approved")}>
                  ✅ 强制通过
                </button>
              )}
              <button className="btn btn-danger" onClick={() => skipObjective(reviewModal.obj.id)}>
                ⏭ 跳过（标记失败）
              </button>
              <button className="btn btn-secondary" onClick={() => setReviewModal(null)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {showPlannerLog && (
        <div className="modal-overlay" onClick={closePlannerLog}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: "90%" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>
                Planner 日志
                {latestPlannerRun?.status === "running" && (
                  <span style={{ fontSize: 12, color: "var(--primary)", marginLeft: 8 }}>● 实时刷新中</span>
                )}
              </h3>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Run #{latestPlannerRun?.id}</span>
            </div>
            <pre className="code-block" style={{ maxHeight: 500, overflow: "auto" }}>
              {plannerLog || "(等待 agent 响应中…)"}
            </pre>
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={closePlannerLog}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {showSupervisorLog && (
        <div className="modal-overlay" onClick={() => setShowSupervisorLog(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: "90%" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Supervisor 日志</h3>
              <button className="btn btn-secondary btn-sm" onClick={viewSupervisorLog}>刷新</button>
            </div>
            <pre className="code-block" style={{ maxHeight: 500, overflow: "auto" }}>{supervisorLog || "(无日志)"}</pre>
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowSupervisorLog(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {showAddProject && (
        <div className="modal-overlay" onClick={() => setShowAddProject(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>新建项目</h3>
            <div className="form-group">
              <label>项目 ID</label>
              <input value={newProject.id} onChange={(e) => setNewProject({ ...newProject, id: e.target.value })} placeholder="my-project" />
            </div>
            <div className="form-group">
              <label>项目名称</label>
              <input value={newProject.name} onChange={(e) => setNewProject({ ...newProject, name: e.target.value })} placeholder="My Project" />
            </div>
            <div className="form-group">
              <label>仓库相对路径</label>
              <input value={newProject.repo_root} onChange={(e) => setNewProject({ ...newProject, repo_root: e.target.value })} placeholder="../my-project" />
            </div>
            <div className="form-group">
              <label>Worktree 相对路径</label>
              <input value={newProject.worktrees_root} onChange={(e) => setNewProject({ ...newProject, worktrees_root: e.target.value })} placeholder="../my-project-worktrees" />
            </div>
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={createProject}>创建</button>
              <button className="btn btn-secondary" onClick={() => setShowAddProject(false)}>取消</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
