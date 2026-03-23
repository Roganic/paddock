import { useEffect, useMemo, useState } from "react";

type Task = {
  id: string;
  title: string;
  role: string;
  status: string;
  depends_on?: string[];
  branch?: string;
  worktree?: string;
  outputs?: string[];
  notes?: string[];
  review?: { decision?: string; merged_commit?: string };
};

type Run = {
  task_id: string;
  status: string;
  role: string;
  pid?: number | null;
  started_at?: string;
  finished_at?: string;
  log_file?: string;
};

type Event = {
  type: string;
  timestamp: string;
  task_id?: string;
  note?: string;
};

type Snapshot = {
  project?: {
    slug: string;
    name: string;
    repo_root: string;
    runtime_root: string;
    big_goal?: string;
    small_goal?: string;
    current_goal?: string;
    current_phase?: string;
    phase_outcome?: string;
    current_gap?: string;
    milestones?: string[];
    success_criteria?: string[];
  };
  goal_management?: {
    goal?: { title?: string; description?: string };
    current_milestone_id?: string;
    current_phase_id?: string;
    milestones?: Array<{ id: string; title: string; description?: string; status?: string }>;
    phases?: Array<{ id: string; milestone_id: string; title: string; description?: string; status?: string; task_ids?: string[] }>;
    success_criteria?: string[];
  };
  tasks: Task[];
  status_counts: Record<string, number>;
  parallelism: { in_progress: number; ready: number; blocked: number; review?: number; mode_score: number };
  pipeline_state: string;
  runs: Run[];
  events: Event[];
  dispatches: { name: string; path: string }[];
  plans: { name: string; path: string }[];
  coordinator: {
    status?: string;
    objective?: string;
    plan_file?: string;
    applied?: boolean;
    applied_changes?: string[];
    started_at?: string;
  } | null;
  git_status: string[];
  worktrees: { path: string; branch?: string; head?: string }[];
  board_markdown: string;
  reviews_markdown: string;
};

const STATUS_ORDER = ["ready", "in_progress", "review", "merged", "blocked", "todo"];
const DISPLAY_TIME_ZONE = "Asia/Shanghai";
const STATUS_LABELS: Record<string, string> = {
  ready: "就绪",
  in_progress: "进行中",
  review: "待验收",
  merged: "已合并",
  merge: "通过",
  partial: "部分吸收",
  blocked: "阻塞",
  todo: "待规划",
  idle: "空闲",
};
const ROLE_LABELS: Record<string, string> = {
  claude_worker: "Claude 开发",
  codex_worker: "Codex 研究",
  codex_integrator: "Codex 整合",
};
const PIPELINE_LABELS: Record<string, string> = {
  active: "活跃推进中",
  queued: "有后续任务待解锁",
  graph_exhausted: "任务图耗尽",
  idle: "空闲",
};
const EVENT_LABELS: Record<string, string> = {
  dispatch_prompt_generated: "生成派工单",
  task_started: "任务启动",
  task_finished: "任务完成",
  task_review_required: "等待验收",
  task_merged: "任务合并",
  task_ready: "任务就绪",
  coordinator_started: "协调者启动",
  coordinator_finished: "协调者完成",
  coordinator_blocked: "协调者阻塞",
  coordinator_applied: "协调者应用计划",
  plan_applied: "计划已写回",
  task_dispatch_dry_run: "模拟派工",
};
const TASK_LABELS: Record<string, string> = {
  "frontend-shell": "前端本地壳子",
  "backend-core": "后端最小骨架",
  "dnd-rules-analysis": "DND 规则提炼",
  "ose-rules-analysis": "OSE 规则提炼",
  "rules-core-integration-v1": "规则内核整合",
  "gm-loop-prototype": "GM 行动闭环原型",
  "gm-loop-prototype-fix": "GM 行动闭环修正",
  "frontend-backend-wireup": "前后端首轮接线",
  "backend-state-bootstrap": "后端初始状态接口",
  "frontend-bootstrap-consumption": "前端接入真实初始状态",
  "backend-state-mutation-loop": "后端状态变更闭环",
  "frontend-state-refresh-after-action": "前端行动后刷新状态",
  "backend-state-reset-endpoint": "后端状态重置接口",
  "frontend-state-panel-polish": "前端状态面板增强",
  "frontend-state-reset-control": "前端状态重置控件",
};

function taskLabel(task: Task) {
  return TASK_LABELS[task.id] ?? task.title;
}

function statusLabel(status: string) {
  return STATUS_LABELS[status] ?? status;
}

function roleLabel(role: string) {
  return ROLE_LABELS[role] ?? role;
}

function eventLabel(type: string) {
  return EVENT_LABELS[type] ?? type;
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

function App() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingGoals, setEditingGoals] = useState(false);
  const [savingGoals, setSavingGoals] = useState(false);
  const [goalDraft, setGoalDraft] = useState<Snapshot["goal_management"] | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/api/snapshot");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Snapshot;
        if (!cancelled) {
          setData(json);
          if (!editingGoals) setGoalDraft(json.goal_management ?? null);
          setError(null);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    };

    load();
    const timer = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [editingGoals]);

  const groupedTasks = useMemo(() => {
    const map = new Map<string, Task[]>();
    STATUS_ORDER.forEach((status) => map.set(status, []));
    for (const task of data?.tasks ?? []) {
      if (!map.has(task.status)) map.set(task.status, []);
      map.get(task.status)!.push(task);
    }
    return map;
  }, [data]);

  const taskMap = useMemo(() => {
    const map = new Map<string, Task>();
    for (const task of data?.tasks ?? []) map.set(task.id, task);
    return map;
  }, [data]);

  const goalMilestones = goalDraft?.milestones ?? [];
  const goalPhases = goalDraft?.phases ?? [];

  async function saveGoals() {
    if (!goalDraft || !data?.project?.slug) return;
    setSavingGoals(true);
    try {
      const res = await fetch("/api/goal-management", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: data.project.slug, goal_management: goalDraft }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEditingGoals(false);
      const refreshed = await fetch("/api/snapshot");
      const json = (await refreshed.json()) as Snapshot;
      setData(json);
      setGoalDraft(json.goal_management ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGoals(false);
    }
  }

  return (
    <div className="admin-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">ForgeFlow</p>
          <h1>ForgeFlow Mission Control</h1>
          <p className="hero-copy">
            观察任务流转、验收闸门、并行度和回退压力，同时把研发控制层与产品本身解耦。
          </p>
          <p className="hero-copy">时区：{DISPLAY_TIME_ZONE}</p>
          <p className="hero-copy">项目：{data?.project?.name ?? "unknown"}</p>
        </div>
        <div className="hero-panel">
          <div className="hero-stat">
            <span>Tasks</span>
            <strong>{data?.tasks.length ?? 0}</strong>
          </div>
          <div className="hero-stat">
            <span>Runs</span>
            <strong>{data?.runs.length ?? 0}</strong>
          </div>
          <div className="hero-stat">
            <span>Events</span>
            <strong>{data?.events.length ?? 0}</strong>
          </div>
        </div>
      </header>

      {loading && <section className="panel">Loading snapshot…</section>}
      {error && <section className="panel error">Snapshot failed: {error}</section>}

      {data && (
        <>
          <section className="metrics-grid">
            {Object.entries(data.status_counts).map(([status, count]) => (
              <article key={status} className={`metric-card status-${status}`}>
                <span>{statusLabel(status)}</span>
                <strong>{count}</strong>
              </article>
            ))}
            <article className="metric-card status-meta">
              <span>并行槽位</span>
              <strong>{data.parallelism.mode_score}</strong>
            </article>
          </section>

          <section className="two-up">
            <article className="panel">
              <div className="panel-head">
                <h2>目标</h2>
                <span>{PIPELINE_LABELS[data.pipeline_state] ?? data.pipeline_state}</span>
              </div>
              <div className="goal-toolbar">
                <button className="action-button" onClick={() => setEditingGoals((v) => !v)}>
                  {editingGoals ? "取消编辑" : "编辑目标"}
                </button>
                {editingGoals && (
                  <button className="action-button action-button-primary" disabled={savingGoals} onClick={saveGoals}>
                    {savingGoals ? "保存中..." : "保存目标"}
                  </button>
                )}
              </div>
              <div className="goal-editor">
                <label className="field-block">
                  <span>总目标</span>
                  {editingGoals ? (
                    <input
                      value={goalDraft?.goal?.title ?? ""}
                      onChange={(e) =>
                        setGoalDraft((prev) => ({ ...prev, goal: { ...(prev?.goal ?? {}), title: e.target.value } }))
                      }
                    />
                  ) : (
                    <p>{goalDraft?.goal?.title || "未设置"}</p>
                  )}
                </label>
                <label className="field-block">
                  <span>目标说明</span>
                  {editingGoals ? (
                    <textarea
                      rows={3}
                      value={goalDraft?.goal?.description ?? ""}
                      onChange={(e) =>
                        setGoalDraft((prev) => ({ ...prev, goal: { ...(prev?.goal ?? {}), description: e.target.value } }))
                      }
                    />
                  ) : (
                    <p>{goalDraft?.goal?.description || "未设置"}</p>
                  )}
                </label>
                <label className="field-block">
                  <span>验收标准</span>
                  {editingGoals ? (
                    <textarea
                      rows={4}
                      value={(goalDraft?.success_criteria ?? []).join("\n")}
                      onChange={(e) =>
                        setGoalDraft((prev) => ({
                          ...prev,
                          success_criteria: e.target.value.split("\n").map((item) => item.trim()).filter(Boolean),
                        }))
                      }
                    />
                  ) : (
                    <p>{(goalDraft?.success_criteria ?? []).join(" / ") || "未设置"}</p>
                  )}
                </label>
              </div>
            </article>

            <article className="panel">
              <div className="panel-head">
                <h2>协调者</h2>
                <span>{statusLabel(data.coordinator?.status ?? "idle")}</span>
              </div>
              <div className="simple-list">
                <div className="info-row">
                  <strong>本轮目标</strong>
                  <span>{data.coordinator?.objective ?? "not running"}</span>
                </div>
                <div className="info-row">
                  <strong>计划文件</strong>
                  <span>{data.coordinator?.plan_file ?? "none"}</span>
                </div>
                <div className="info-row">
                  <strong>已应用</strong>
                  <span>{String(data.coordinator?.applied ?? false)}</span>
                </div>
                <div className="info-row">
                  <strong>开始时间</strong>
                  <span>{formatTimestamp(data.coordinator?.started_at)}</span>
                </div>
              </div>
            </article>
          </section>

          <section className="panel panel-scroll">
            <div className="panel-head">
              <h2>Goal Delivery Map</h2>
              <span>{goalMilestones.length} 个里程碑</span>
            </div>
            <div className="goal-map panel-scroll-area">
              {goalMilestones.map((milestone, milestoneIndex) => {
                const linkedPhases = goalPhases.filter((phase) => phase.milestone_id === milestone.id);
                return (
                  <article key={milestone.id} className="milestone-card">
                    <div className="task-top">
                      <span className="task-id">M{milestoneIndex + 1}</span>
                      <span className="run-status">{statusLabel(milestone.status ?? "todo")}</span>
                    </div>
                    {editingGoals ? (
                      <>
                        <input
                          value={milestone.title}
                          onChange={(e) =>
                            setGoalDraft((prev) => ({
                              ...prev,
                              milestones: (prev?.milestones ?? []).map((item) =>
                                item.id === milestone.id ? { ...item, title: e.target.value } : item
                              ),
                            }))
                          }
                        />
                        <textarea
                          rows={2}
                          value={milestone.description ?? ""}
                          onChange={(e) =>
                            setGoalDraft((prev) => ({
                              ...prev,
                              milestones: (prev?.milestones ?? []).map((item) =>
                                item.id === milestone.id ? { ...item, description: e.target.value } : item
                              ),
                            }))
                          }
                        />
                      </>
                    ) : (
                      <>
                        <h3>{milestone.title}</h3>
                        <p className="muted">{milestone.description}</p>
                      </>
                    )}
                    <div className="phase-stack">
                      {linkedPhases.map((phase, phaseIndex) => (
                        <div key={phase.id} className="phase-card">
                          <div className="task-top">
                            <span className="task-id">P{milestoneIndex + 1}.{phaseIndex + 1}</span>
                            <span className="run-status">{statusLabel(phase.status ?? "todo")}</span>
                          </div>
                          {editingGoals ? (
                            <>
                              <input
                                value={phase.title}
                                onChange={(e) =>
                                  setGoalDraft((prev) => ({
                                    ...prev,
                                    phases: (prev?.phases ?? []).map((item) =>
                                      item.id === phase.id ? { ...item, title: e.target.value } : item
                                    ),
                                  }))
                                }
                              />
                              <textarea
                                rows={2}
                                value={phase.description ?? ""}
                                onChange={(e) =>
                                  setGoalDraft((prev) => ({
                                    ...prev,
                                    phases: (prev?.phases ?? []).map((item) =>
                                      item.id === phase.id ? { ...item, description: e.target.value } : item
                                    ),
                                  }))
                                }
                              />
                              <textarea
                                rows={3}
                                value={(phase.task_ids ?? []).join("\n")}
                                onChange={(e) =>
                                  setGoalDraft((prev) => ({
                                    ...prev,
                                    phases: (prev?.phases ?? []).map((item) =>
                                      item.id === phase.id
                                        ? {
                                            ...item,
                                            task_ids: e.target.value.split("\n").map((v) => v.trim()).filter(Boolean),
                                          }
                                        : item
                                    ),
                                  }))
                                }
                              />
                            </>
                          ) : (
                            <>
                              <strong>{phase.title}</strong>
                              <p className="muted">{phase.description}</p>
                            </>
                          )}
                          <div className="phase-task-list">
                            {(phase.task_ids ?? []).map((taskId) => {
                              const task = taskMap.get(taskId);
                              if (!task) {
                                return (
                                  <div key={taskId} className="linked-task linked-task-missing">
                                    <strong>{taskId}</strong>
                                    <span className="muted">未找到任务定义</span>
                                  </div>
                                );
                              }
                              return (
                                <div key={task.id} className="linked-task">
                                  <div className="task-top">
                                    <strong>{taskLabel(task)}</strong>
                                    <span className="run-status">{statusLabel(task.status)}</span>
                                  </div>
                                  <div className="muted">{roleLabel(task.role)}</div>
                                  {task.notes?.[0] && <div className="muted">{task.notes[0]}</div>}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="kanban">
            {STATUS_ORDER.map((status) => (
              <div key={status} className="kanban-column">
                <div className="column-head">
                  <h2>{statusLabel(status)}</h2>
                  <span>{groupedTasks.get(status)?.length ?? 0}</span>
                </div>
                <div className="column-body">
                  {(groupedTasks.get(status) ?? []).map((task) => (
                    <article key={task.id} className="task-card">
                      <div className="task-top">
                        <span className="task-id">{task.id}</span>
                        <span className={`role-tag ${task.role}`}>{roleLabel(task.role)}</span>
                      </div>
                      <h3>{taskLabel(task)}</h3>
                      {task.depends_on && task.depends_on.length > 0 && (
                        <p className="deps">依赖：{task.depends_on.join(", ")}</p>
                      )}
                      {task.review?.decision && (
                        <p className="review-chip">验收：{statusLabel(task.review.decision)}</p>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </section>

          <section className="three-up">
            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>流量压力</h2>
              </div>
              <div className="simple-list">
                <div className="info-row">
                  <strong>进行中</strong>
                  <span>{data.parallelism.in_progress}</span>
                </div>
                <div className="info-row">
                  <strong>就绪</strong>
                  <span>{data.parallelism.ready}</span>
                </div>
                <div className="info-row">
                  <strong>阻塞</strong>
                  <span>{data.parallelism.blocked}</span>
                </div>
                <div className="info-row">
                  <strong>并行评分</strong>
                  <span>{data.parallelism.mode_score}</span>
                </div>
              </div>
            </article>

            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>时间线</h2>
                <span>{data.events.length} 条事件</span>
              </div>
              <div className="timeline">
                {data.events.slice().reverse().map((event, index) => (
                  <div key={`${event.timestamp}-${index}`} className="timeline-item">
                    <div className="timeline-dot" />
                    <div>
                      <div className="timeline-title">
                        <strong>{eventLabel(event.type)}</strong>
                        <span>{event.task_id ?? "system"}</span>
                      </div>
                      <div className="timeline-meta">{formatTimestamp(event.timestamp)}</div>
                      {event.note && <p>{event.note}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </article>

            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>运行中任务</h2>
                <span>{data.runs.length}</span>
              </div>
              <div className="runs-list">
                {data.runs.map((run) => (
                  <div key={run.task_id} className="run-row">
                    <div>
                      <strong>{TASK_LABELS[run.task_id] ?? run.task_id}</strong>
                      <div className="muted">{roleLabel(run.role)}</div>
                      <div className="muted">
                        {formatTimestamp(run.started_at)}
                        {run.finished_at ? ` -> ${formatTimestamp(run.finished_at)}` : ""}
                      </div>
                    </div>
                    <div className="run-status">{statusLabel(run.status)}</div>
                  </div>
                ))}
              </div>
            </article>
          </section>

          <section className="three-up">
            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>Worktree</h2>
              </div>
              <ul className="simple-list">
                {data.worktrees.map((wt) => (
                  <li key={wt.path}>
                    <strong>{wt.branch ?? "detached"}</strong>
                    <span>{wt.path}</span>
                  </li>
                ))}
              </ul>
            </article>

            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>派工队列</h2>
              </div>
              <ul className="simple-list">
                {data.dispatches.map((item) => (
                  <li key={item.path}>
                    <strong>{item.name}</strong>
                    <span>{item.path}</span>
                  </li>
                ))}
              </ul>
            </article>

            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>协调计划</h2>
              </div>
              <ul className="simple-list">
                {data.plans.length === 0 && (
                  <li>
                    <span>No plans yet</span>
                  </li>
                )}
                {data.plans.map((item) => (
                  <li key={item.path}>
                    <strong>{item.name}</strong>
                    <span>{item.path}</span>
                  </li>
                ))}
              </ul>
            </article>
          </section>

          <section className="two-up">
            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>Git 状态</h2>
                <span>项目仓库</span>
              </div>
              <pre className="code-block">{data.git_status.join("\n") || "clean"}</pre>
            </article>
            <article className="panel panel-scroll">
              <div className="panel-head">
                <h2>看板快照</h2>
                <span>runtime board.md</span>
              </div>
              <pre className="code-block">{data.board_markdown}</pre>
            </article>
          </section>
        </>
      )}
    </div>
  );
}

export default App;
