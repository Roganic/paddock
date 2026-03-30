import { useEffect, useMemo, useState } from "react";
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
  status: "todo" | "ready" | "active" | "done" | "failed" | "paused";
  priority?: number;
  session_budget?: FlowConfig;
  outcome_summary?: string;
  branch?: string;
  worktree?: string;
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

const OBJ_STATUS_ORDER: Objective["status"][] = ["todo", "ready", "active", "done", "failed", "paused"];

const STATUS_LABELS: Record<string, string> = {
  todo: "待规划",
  ready: "就绪",
  active: "进行中",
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

function GoalsPanel({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  const [goalsData, setGoalsData] = useState<{
    goal: Goal | null;
    milestone: Milestone | null;
    phase: Phase | null;
    all_goals: Goal[];
    all_milestones: Milestone[];
    all_phases: Phase[];
  } | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!projectId) return;
    fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`)
      .then((r) => r.json())
      .then((json) => setGoalsData(json))
      .catch((err) => console.error(err));
  }, [projectId]);

  const saveGoals = async () => {
    if (!projectId || !goalsData) return;
    try {
      await fetch(`${API_BASE}/api/v2/projects/${projectId}/goals`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: goalsData.goal,
          milestone: goalsData.milestone,
          phase: goalsData.phase,
        }),
      });
      setEditing(false);
      onSaved();
    } catch (e) {
      alert("保存失败");
    }
  };

  if (!goalsData) return <section className="panel">Loading goals…</section>;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>目标管理</h2>
        <div className="header-actions">
          {editing ? (
            <>
              <button className="btn btn-primary btn-sm" onClick={saveGoals}>保存</button>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>取消</button>
            </>
          ) : (
            <button className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>编辑</button>
          )}
        </div>
      </div>
      <div className="goals-container">
        {editing ? (
          <div className="goal-section">
            <div className="form-group">
              <label>当前目标</label>
              <input
                value={goalsData.goal?.title || ""}
                onChange={(e) => setGoalsData({ ...goalsData, goal: { ...(goalsData.goal || { id: "goal-1" }), title: e.target.value } })}
              />
            </div>
            <div className="form-group">
              <label>当前里程碑</label>
              <input
                value={goalsData.milestone?.title || ""}
                onChange={(e) => setGoalsData({ ...goalsData, milestone: { ...(goalsData.milestone || { id: "m-1", goal_id: goalsData.goal?.id || "" }), title: e.target.value } })}
              />
            </div>
            <div className="form-group">
              <label>当前阶段</label>
              <input
                value={goalsData.phase?.title || ""}
                onChange={(e) => setGoalsData({ ...goalsData, phase: { ...(goalsData.phase || { id: "p-1", milestone_id: goalsData.milestone?.id || "" }), title: e.target.value } })}
              />
            </div>
          </div>
        ) : (
          <div className="goal-section">
            <div className="goal-header">
              <h3>{goalsData.goal?.title || "未设定目标"}</h3>
            </div>
            <div className="action-item">
              <strong>里程碑：</strong>{goalsData.milestone?.title || "-"}
            </div>
            <div className="action-item">
              <strong>阶段：</strong>{goalsData.phase?.title || "-"}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function AgentConfigPanel({ onRefresh }: { onRefresh: () => void }) {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [healthData, setHealthData] = useState<{ config: AgentConfig; health: { status: string; message: string; latency_ms: number; version: string } }[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<AgentConfig | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newAgent, setNewAgent] = useState<Partial<AgentConfig>>({ enabled: true, cli_command: "claude", command_template: "claude -p {prompt_file}" });

  const load = async () => {
    setLoading(true);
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
      setLoading(false);
    }
  };

  const checkHealth = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v2/agents/health`, { method: "POST" });
      const json = await res.json();
      setHealthData(json.agents || []);
    } catch (e) {
      console.error(e);
    }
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

  const updateWorkerStrategy = async (worker: Worker, strategy: WorkerStrategy) => {
    try {
      await fetch(`${API_BASE}/api/v2/workers/${worker.id}/strategy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(strategy),
      });
      await load();
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading) return <section className="panel">Loading agents…</section>;

  return (
    <div className="agent-config-panel">
      <section className="panel">
        <div className="panel-head">
          <h2>Agents ({agents.length})</h2>
          <div className="header-actions">
            <button className="btn btn-secondary btn-sm" onClick={checkHealth}>健康检查</button>
            <button className="btn btn-primary btn-sm" onClick={() => setShowAdd(true)}>+ 新增</button>
            <button className="btn btn-secondary btn-sm" onClick={load}>刷新</button>
          </div>
        </div>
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
                    <span className={`health-badge ${health.status}`}>
                      {health.status} ({Math.round(health.latency_ms)}ms)
                    </span>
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
              </div>
              <div className="agent-desc">{worker.description || "-"}</div>
              <div className="config-table">
                <div className="form-group">
                  <label>策略模式</label>
                  <select
                    value={worker.strategy?.mode || "fixed"}
                    onChange={(e) =>
                      updateWorkerStrategy(worker, {
                        ...(worker.strategy || { fixed_agent: "", agent_priority: [], content_rules: [] }),
                        mode: e.target.value as any,
                      })
                    }
                  >
                    <option value="fixed">固定 Agent</option>
                    <option value="auto">自动选择</option>
                  </select>
                </div>
                {worker.strategy?.mode === "fixed" && (
                  <div className="form-group">
                    <label>固定 Agent</label>
                    <select
                      value={worker.strategy?.fixed_agent || ""}
                      onChange={(e) =>
                        updateWorkerStrategy(worker, {
                          ...(worker.strategy || { mode: "fixed", agent_priority: [], content_rules: [] }),
                          fixed_agent: e.target.value,
                        })
                      }
                    >
                      <option value="">-</option>
                      {agents.filter((a) => a.enabled).map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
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
        <div className="modal-overlay" onClick={() => setEditing(null)}>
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
        <div className="modal-overlay" onClick={() => setShowAdd(false)}>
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

// ==================== App ====================

function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState<string>("");
  const [data, setData] = useState<V2Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [sessionLog, setSessionLog] = useState<{ session: Session; log: string } | null>(null);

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

  const createProject = async () => {
    if (!newProject.id || !newProject.name) return;
    try {
      const payload = {
        ...newProject,
        integrator_only_patterns: [],
        max_parallel_sessions: 2,
        session_defaults: { scope_level: "medium", max_commits_per_session: 5, max_minutes_per_session: 30 },
        enabled: true,
      };
      await fetch(`${API_BASE}/api/v2/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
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

  const cancelSession = async (sessionId: number) => {
    if (!confirm("确定取消此 Session？")) return;
    try {
      await fetch(`${API_BASE}/api/v2/sessions/${sessionId}/cancel`, { method: "POST" });
      refreshData();
    } catch (e) {
      alert("取消失败");
    }
  };

  const triggerPlanner = async () => {
    if (!selectedProject) return;
    try {
      await fetch(`${API_BASE}/api/v2/projects/${selectedProject}/planner/trigger`, { method: "POST" });
      alert("Planner 已触发");
    } catch (e) {
      alert("触发失败");
    }
  };

  const renderOverview = () => (
    <>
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
            {data!.events.slice().reverse().map((event, index) => (
              <div key={`${event.timestamp}-${index}`} className="timeline-item">
                <div className="timeline-dot" />
                <div>
                  <div className="timeline-title"><strong>{eventLabel(event.type)}</strong></div>
                  <div className="timeline-meta">{formatTimestamp(event.timestamp)}</div>
                  {event.payload && event.payload.note && <p>{String(event.payload.note)}</p>}
                </div>
              </div>
            ))}
          </div>
        </article>

        <article className="panel panel-scroll">
          <div className="panel-head"><h2>最近 Session</h2><span>{data!.sessions.recent.length}</span></div>
          <div className="runs-list">
            {data!.sessions.recent.map((s) => (
              <div key={s.id} className="run-row" onClick={() => viewSessionLog(s)} style={{ cursor: "pointer" }}>
                <div>
                  <strong>Session #{s.id}</strong>
                  <div className="muted">{s.objective_id}</div>
                  <div className="muted">{formatTimestamp(s.started_at)}</div>
                </div>
                <div className="run-status">{statusLabel(s.status)}</div>
              </div>
            ))}
          </div>
        </article>

        <article className="panel panel-scroll">
          <div className="panel-head"><h2>快捷操作</h2></div>
          <div className="simple-list" style={{ gap: 8 }}>
            <button className="btn btn-primary" onClick={triggerPlanner}>触发 Planner</button>
            <button className="btn btn-secondary" onClick={refreshData}>刷新数据</button>
          </div>
        </article>
      </section>
    </>
  );

  const renderObjectives = () => (
    <section className="kanban">
      {OBJ_STATUS_ORDER.map((status) => (
        <div key={status} className="kanban-column">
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
            <div>
              <strong>Session #{s.id}</strong>
              <div className="muted">Objective: {s.objective_id}</div>
              <div className="muted">Agent: {s.agent_id || "-"}</div>
              <div className="muted">{formatTimestamp(s.started_at)} {s.finished_at ? `-> ${formatTimestamp(s.finished_at)}` : ""}</div>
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
          <p className="eyebrow">ForgeFlow</p>
          <h1>Mission Control</h1>
          <p className="hero-copy">多 Agent 协作研发控制平面 · {data?.project?.name ?? "-"}</p>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <select
            className="btn btn-secondary"
            value={selectedProject}
            onChange={(e) => setSelectedProject(e.target.value)}
            style={{ minWidth: 160 }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <button className="btn btn-primary" onClick={() => setShowAddProject(true)}>+</button>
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
