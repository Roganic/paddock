import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

// ==================== 类型定义 ====================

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

type AgentConfig = {
  id: string;
  name: string;
  type: "claude" | "codex" | "kimi";
  enabled: boolean;
  command_template: string;
  env: Record<string, string>;
  extra_args: Record<string, unknown>;
  description: string;
  icon: string;
  color: string;
};

type AgentHealth = {
  config: AgentConfig;
  health: {
    status: "ok" | "error" | "unknown" | "not_configured";
    message: string;
    latency_ms: number;
    version: string;
  };
};

type HealthCheckLog = {
  timestamp: string;
  agent_id: string;
  agent_name: string;
  command: string;
  stdout: string;
  stderr: string;
  exit_code: number;
  latency_ms: number;
  status: string;
  error: string;
};

// V2 API Worker Strategy
type WorkerStrategy = {
  mode: "fixed" | "auto";
  fixed_agent: string;
  agent_priority: string[];
  content_rules: unknown[];
};

type Worker = {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  strategy: WorkerStrategy;
};

// 目标管理三层结构
type Goal = {
  id: string;
  title: string;
  description: string;
  status: string;
};

type Milestone = {
  id: string;
  goal_id: string;
  title: string;
  description: string;
  status: string;
  order: number;
};

type Action = {
  id: string;
  milestone_id: string;
  title: string;
  description: string;
  acceptance_criteria: string[];
  status: string;
  task_ids?: string[];
};

type GoalManagementV2 = {
  goals: Goal[];
  milestones: Milestone[];
  actions: Action[];
  current_goal_id: string;
  current_milestone_id: string;
};

type Snapshot = {
  project?: {
    slug: string;
    name: string;
    repo_root: string;
    runtime_root: string;
  };
  goal_management?: GoalManagementV2;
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
  agents?: AgentConfig[];
};

// ==================== 常量 ====================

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
  active: "活跃",
  completed: "已完成",
};

const ROLE_LABELS: Record<string, string> = {
  claude_worker: "Claude 开发",
  codex_worker: "Codex 研究",
  codex_integrator: "Codex 整合",
  kimi_worker: "Kimi 开发",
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

// ==================== 工具函数 ====================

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

// ==================== 组件 ====================

// 标签页组件
type Tab = "overview" | "goals" | "kanban" | "agents" | "logs";

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button className={`tab-button ${active ? "active" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

// Agent 配置面板（包含健康检查日志和派发策略）
function AgentConfigPanel({
  agents: agentsConfig,
  onRefresh,
}: {
  agents: AgentConfig[];
  onRefresh: () => void;
}) {
  const [healthData, setHealthData] = useState<AgentHealth[]>([]);
  
  // 组合 agents 配置和健康数据
  const agents: AgentHealth[] = useMemo(() => {
    return agentsConfig.map(config => {
      const health = healthData.find(h => h.config.id === config.id)?.health;
      return {
        config,
        health: health || { status: "unknown", message: "未检查", latency_ms: 0, version: "" }
      };
    });
  }, [agentsConfig, healthData]);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<AgentConfig | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newAgent, setNewAgent] = useState<Partial<AgentConfig>>({
    type: "kimi",
    enabled: true,
  });
  
  // 健康检查日志
  const [healthLogs, setHealthLogs] = useState<HealthCheckLog[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [selectedAgentForLogs, setSelectedAgentForLogs] = useState<string | null>(null);
  
  // Workers 配置
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [showStrategy, setShowStrategy] = useState(false);
  const [strategyLoading, setStrategyLoading] = useState(false);
  
  // 派发预览
  const [previewRole, setPreviewRole] = useState("developer");
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewResult, setPreviewResult] = useState<{
    worker_id: string;
    agent_id: string;
    agent_name: string;
    command: string[];
    reason: string;
    strategy_mode: string;
  } | null>(null);

  // 加载 Workers
  const loadWorkers = async () => {
    try {
      const res = await fetch("/api/v2/workers");
      const data = await res.json();
      setWorkers(data.workers || []);
    } catch (err) {
      console.error("Load workers failed:", err);
    }
  };

  const checkHealth = async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/v2/agents/health", { method: "POST" });
      const data = await res.json();
      setHealthData(data.agents);
      // 刷新日志
      loadHealthLogs();
    } catch (err) {
      console.error("Health check failed:", err);
    } finally {
      setChecking(false);
    }
  };

  const loadHealthLogs = async (agentId?: string) => {
    try {
      const url = agentId 
        ? `/api/v2/agents/health-logs?agent_id=${agentId}&limit=50`
        : "/api/v2/agents/health-logs?limit=50";
      const res = await fetch(url);
      const data = await res.json();
      setHealthLogs(data.logs);
    } catch (err) {
      console.error("Load health logs failed:", err);
    }
  };

  const toggleAgent = async (agent: AgentConfig) => {
    try {
      await fetch(`/api/v2/agents/${agent.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...agent, enabled: !agent.enabled }),
      });
      onRefresh();
    } catch (err) {
      console.error("Toggle failed:", err);
    }
  };

  const saveAgent = async () => {
    if (!editing) return;
    try {
      await fetch(`/api/v2/agents/${editing.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editing),
      });
      setEditing(null);
      onRefresh();
    } catch (err) {
      console.error("Save failed:", err);
    }
  };

  const addAgent = async () => {
    if (!newAgent.id || !newAgent.name) return;
    try {
      await fetch("/api/v2/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newAgent),
      });
      setShowAdd(false);
      setNewAgent({ type: "kimi", enabled: true });
      onRefresh();
    } catch (err) {
      console.error("Add failed:", err);
    }
  };

  const deleteAgent = async (id: string) => {
    if (!confirm("确定删除此 Agent 配置？")) return;
    try {
      await fetch(`/api/v2/agents/${id}`, { method: "DELETE" });
      onRefresh();
    } catch (err) {
      console.error("Delete failed:", err);
    }
  };

  const saveWorkerStrategy = async (worker: Worker) => {
    setStrategyLoading(true);
    try {
      await fetch(`/api/v2/workers/${worker.id}/strategy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(worker.strategy),
      });
      alert(`Worker "${worker.name}" 策略已保存`);
    } catch (err) {
      console.error("Save strategy failed:", err);
      alert("保存失败");
    } finally {
      setStrategyLoading(false);
    }
  };

  const previewDispatch = async () => {
    try {
      const res = await fetch(`/api/v2/workers/${previewRole}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: previewTitle || "测试任务",
          description: "任务派发预览",
        }),
      });
      const data = await res.json();
      if (data.ok && data.result) {
        setPreviewResult(data.result);
      }
    } catch (err) {
      console.error("Preview failed:", err);
    }
  };

  const openLogs = (agentId: string) => {
    setSelectedAgentForLogs(agentId);
    loadHealthLogs(agentId);
    setShowLogs(true);
  };

  // 初始化加载 workers
  useEffect(() => {
    loadWorkers();
  }, []);

  const filteredLogs = selectedAgentForLogs
    ? healthLogs.filter((l) => l.agent_id === selectedAgentForLogs)
    : healthLogs;

  return (
    <div className="agent-config-panel">
      <div className="panel-header">
        <h2>Agent 配置</h2>
        <div className="header-actions">
          <button className="btn btn-secondary" onClick={checkHealth} disabled={checking}>
            {checking ? "检查中..." : "测试接口"}
          </button>
          <button className="btn btn-secondary" onClick={() => { loadHealthLogs(); setShowLogs(true); }}>
            查看日志
          </button>
          <button className="btn btn-secondary" onClick={() => setShowStrategy(true)}>
            派发策略
          </button>
          <button className="btn btn-primary" onClick={() => setShowAdd(true)}>
            + 添加 Agent
          </button>
        </div>
      </div>

      <div className="agent-list">
        {agents.map((agentWithHealth) => {
          const config = agentWithHealth.config;
          const health = agentWithHealth.health;
          return (
            <div key={config.id} className={`agent-card ${config.enabled ? "enabled" : "disabled"}`}>
              <div className="agent-header">
                <div className="agent-icon" style={{ background: config.color }}>
                  {config.icon || "🤖"}
                </div>
                <div className="agent-info">
                  <h3>{config.name}</h3>
                  <span className="agent-type">{config.type}</span>
                  <p className="agent-desc">{config.description}</p>
                </div>
                <div className="agent-status">
                  <span className={`health-badge ${health.status}`}>{health.status}</span>
                  {health.latency_ms > 0 && (
                    <span className="latency">{health.latency_ms.toFixed(0)}ms</span>
                  )}
                </div>
              </div>
              
              {health.message && health.status !== "ok" && (
                <div className="health-message">{health.message}</div>
              )}

              <div className="agent-actions">
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    onChange={() => toggleAgent(config)}
                  />
                  <span>{config.enabled ? "已启用" : "已禁用"}</span>
                </label>
                <button className="btn btn-sm" onClick={() => setEditing(config)}>
                  编辑
                </button>
                <button className="btn btn-sm" onClick={() => openLogs(config.id)}>
                  日志
                </button>
                <button className="btn btn-sm btn-danger" onClick={() => deleteAgent(config.id)}>
                  删除
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* 编辑弹窗 */}
      {editing && (
        <div className="modal-overlay" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>编辑 Agent</h3>
            <div className="form-group">
              <label>名称</label>
              <input
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </div>
            <div className="form-group">
              <label>描述</label>
              <input
                value={editing.description}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </div>
            <div className="form-group">
              <label>命令模板</label>
              <textarea
                rows={3}
                value={editing.command_template}
                onChange={(e) => setEditing({ ...editing, command_template: e.target.value })}
                placeholder="claude --prompt-file {prompt_file} --working-dir {worktree}"
              />
            </div>
            <div className="form-group">
              <label>图标</label>
              <input
                value={editing.icon}
                onChange={(e) => setEditing({ ...editing, icon: e.target.value })}
              />
            </div>
            <div className="form-group">
              <label>颜色</label>
              <input
                type="color"
                value={editing.color}
                onChange={(e) => setEditing({ ...editing, color: e.target.value })}
              />
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={saveAgent}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 添加弹窗 */}
      {showAdd && (
        <div className="modal-overlay" onClick={() => setShowAdd(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>添加 Agent</h3>
            <div className="form-group">
              <label>ID (唯一标识)</label>
              <input
                value={newAgent.id || ""}
                onChange={(e) => setNewAgent({ ...newAgent, id: e.target.value })}
                placeholder="kimi-pro"
              />
            </div>
            <div className="form-group">
              <label>名称</label>
              <input
                value={newAgent.name || ""}
                onChange={(e) => setNewAgent({ ...newAgent, name: e.target.value })}
                placeholder="Kimi Pro"
              />
            </div>
            <div className="form-group">
              <label>类型</label>
              <select
                value={newAgent.type}
                onChange={(e) =>
                  setNewAgent({ ...newAgent, type: e.target.value as AgentConfig["type"] })
                }
              >
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="kimi">Kimi</option>
              </select>
            </div>
            <div className="form-group">
              <label>描述</label>
              <input
                value={(newAgent.description as string) || ""}
                onChange={(e) => setNewAgent({ ...newAgent, description: e.target.value })}
              />
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setShowAdd(false)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={addAgent}>
                添加
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 健康检查日志弹窗 */}
      {showLogs && (
        <div className="modal-overlay" onClick={() => setShowLogs(false)}>
          <div className="modal modal-large" onClick={(e) => e.stopPropagation()}>
            <h3>健康检查日志 {selectedAgentForLogs && `- ${selectedAgentForLogs}`}</h3>
            <div className="health-logs">
              {filteredLogs.length === 0 ? (
                <p className="empty">暂无日志</p>
              ) : (
                filteredLogs.map((log, idx) => (
                  <div key={idx} className={`log-entry ${log.status}`}>
                    <div className="log-header">
                      <span className="log-time">{formatTimestamp(log.timestamp)}</span>
                      <span className={`log-status ${log.status}`}>{log.status}</span>
                      <span className="log-agent">{log.agent_name}</span>
                      <span className="log-latency">{log.latency_ms.toFixed(0)}ms</span>
                    </div>
                    <div className="log-command">
                      <code>{log.command}</code>
                    </div>
                    {log.exit_code !== 0 && (
                      <div className="log-exit">Exit: {log.exit_code}</div>
                    )}
                    {log.stdout && (
                      <pre className="log-output">{log.stdout}</pre>
                    )}
                    {log.stderr && (
                      <pre className="log-error">{log.stderr}</pre>
                    )}
                    {log.error && (
                      <div className="log-error-msg">{log.error}</div>
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setShowLogs(false)}>
                关闭
              </button>
              <button className="btn btn-secondary" onClick={() => loadHealthLogs(selectedAgentForLogs || undefined)}>
                刷新
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 派发策略弹窗 */}
      {showStrategy && (
        <div className="modal-overlay" onClick={() => setShowStrategy(false)}>
          <div className="modal modal-large" onClick={(e) => e.stopPropagation()}>
            <h3>Worker 派发策略配置</h3>
            <p className="hint">每个 Worker 逻辑角色可以独立配置派发策略</p>
            
            <div className="workers-config-section">
              {workers.map((worker, idx) => (
                <div key={worker.id} className="worker-config-card" style={{ marginBottom: "1.5rem", padding: "1rem", border: "1px solid #e5e7eb", borderRadius: "0.5rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "1rem" }}>
                    <span style={{ fontSize: "1.5rem" }}>{worker.icon}</span>
                    <div>
                      <strong>{worker.name}</strong>
                      <span style={{ color: "#6b7280", fontSize: "0.875rem", marginLeft: "0.5rem" }}>{worker.id}</span>
                    </div>
                    <span style={{ marginLeft: "auto", color: "#6b7280", fontSize: "0.875rem" }}>{worker.description}</span>
                  </div>
                  
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <label className="field-block">
                      <span>策略模式</span>
                      <select
                        value={worker.strategy.mode}
                        onChange={(e) => {
                          const newWorkers = [...workers];
                          newWorkers[idx].strategy.mode = e.target.value as "fixed" | "auto";
                          setWorkers(newWorkers);
                        }}
                      >
                        <option value="fixed">固定指派</option>
                        <option value="auto">自动选择</option>
                      </select>
                    </label>
                    
                    {worker.strategy.mode === "fixed" ? (
                      <label className="field-block">
                        <span>固定 Agent</span>
                        <select
                          value={worker.strategy.fixed_agent}
                          onChange={(e) => {
                            const newWorkers = [...workers];
                            newWorkers[idx].strategy.fixed_agent = e.target.value;
                            setWorkers(newWorkers);
                          }}
                        >
                          <option value="">请选择...</option>
                          {agents.filter(a => a.config.enabled).map((a) => (
                            <option key={a.config.id} value={a.config.id}>{a.config.name}</option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label className="field-block">
                        <span>优先级列表 (逗号分隔)</span>
                        <input
                          type="text"
                          value={worker.strategy.agent_priority.join(", ")}
                          onChange={(e) => {
                            const newWorkers = [...workers];
                            newWorkers[idx].strategy.agent_priority = e.target.value.split(/[,\s]+/).filter(Boolean);
                            setWorkers(newWorkers);
                          }}
                          placeholder="agent1, agent2, agent3"
                        />
                      </label>
                    )}
                  </div>
                  
                  <div style={{ marginTop: "1rem", textAlign: "right" }}>
                    <button 
                      className="btn btn-primary btn-small" 
                      onClick={() => saveWorkerStrategy(worker)}
                      disabled={strategyLoading}
                    >
                      保存
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="strategy-preview" style={{ marginTop: "2rem", paddingTop: "1.5rem", borderTop: "2px solid #e5e7eb" }}>
              <h4>派发预览</h4>
              <div className="preview-form" style={{ display: "flex", gap: "0.5rem", marginBottom: "1rem" }}>
                <select
                  value={previewRole}
                  onChange={(e) => setPreviewRole(e.target.value)}
                >
                  {workers.map(w => (
                    <option key={w.id} value={w.id}>{w.name} ({w.id})</option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="任务标题（可选）"
                  value={previewTitle}
                  onChange={(e) => setPreviewTitle(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button className="btn btn-secondary" onClick={previewDispatch}>
                  预览
                </button>
              </div>
              {previewResult && (
                <div className="preview-result" style={{ background: "#f9fafb", padding: "1rem", borderRadius: "0.5rem" }}>
                  <p><strong>Worker:</strong> {previewResult.worker_id}</p>
                  <p><strong>策略模式:</strong> {previewResult.strategy_mode === "fixed" ? "固定指派" : "自动选择"}</p>
                  <p><strong>选中 Agent:</strong> <span style={{ color: "#2563eb" }}>{previewResult.agent_name}</span></p>
                  <p><strong>原因:</strong> {previewResult.reason}</p>
                  <details>
                    <summary>命令详情</summary>
                    <code style={{ display: "block", marginTop: "0.5rem", padding: "0.5rem", background: "#1f2937", color: "#e5e7eb", borderRadius: "0.25rem", overflowX: "auto" }}>
                      {previewResult.command?.join(" ") || "N/A"}
                    </code>
                  </details>
                </div>
              )}
            </div>

            <div className="modal-actions">
              <button className="btn" onClick={() => setShowStrategy(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 目标管理三层结构组件
function GoalManagementV2Panel({
  data,
  onSave,
}: {
  data: GoalManagementV2;
  onSave: (data: GoalManagementV2) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<GoalManagementV2>(data);
  const [selectedMilestone, setSelectedMilestone] = useState<Milestone | null>(null);
  const [markdownMode, setMarkdownMode] = useState(false);
  const [markdownText, setMarkdownText] = useState("");

  // 同步外部数据 - 仅在非编辑模式下同步，避免编辑时被打断
  useEffect(() => {
    if (!editing) {
      setDraft(data);
    }
  }, [data, editing]);

  const goals = draft.goals || [];
  const milestones = draft.milestones || [];
  const actions = draft.actions || [];

  const getMilestoneActions = (milestoneId: string) => {
    return actions.filter((a) => a.milestone_id === milestoneId);
  };

  const getGoalMilestones = (goalId: string) => {
    return milestones
      .filter((m) => m.goal_id === goalId)
      .sort((a, b) => a.order - b.order);
  };

  const handleSave = () => {
    onSave(draft);
    setEditing(false);
  };

  const toMarkdown = async () => {
    try {
      const res = await fetch("/api/goal-management-v2/to-markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: draft }),
      });
      const result = await res.json();
      setMarkdownText(result.markdown);
      setMarkdownMode(true);
    } catch (err) {
      console.error("Convert to markdown failed:", err);
    }
  };

  const fromMarkdown = async () => {
    try {
      const res = await fetch("/api/goal-management-v2/parse-markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markdown: markdownText }),
      });
      const result = await res.json();
      setDraft({
        ...draft,
        goals: result.goals,
        milestones: result.milestones,
        actions: result.actions,
      });
      setMarkdownMode(false);
    } catch (err) {
      console.error("Parse markdown failed:", err);
    }
  };

  const validateMarkdown = (text: string): string | null => {
    const lines = text.split("\n");
    let hasGoal = false;
    
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      
      // 检查目标格式 # 标题
      if (line.startsWith("# ") && !line.startsWith("## ")) {
        hasGoal = true;
        const title = line.substring(2).trim();
        if (!title) return `第 ${i + 1} 行：目标标题不能为空`;
      }
      
      // 检查里程碑格式 ## 标题
      if (line.startsWith("## ")) {
        if (!hasGoal) return `第 ${i + 1} 行：里程碑必须在目标之下`;
        const title = line.substring(3).trim();
        if (!title) return `第 ${i + 1} 行：里程碑标题不能为空`;
      }
      
      // 检查动作格式 - 标题
      if (line.startsWith("- ") && !line.startsWith("- [ ]")) {
        const title = line.substring(2).trim();
        if (!title) return `第 ${i + 1} 行：动作标题不能为空`;
      }
    }
    
    if (!hasGoal) return "至少需要一个目标 (# 标题)";
    return null;
  };

  const addGoal = () => {
    const newGoal: Goal = {
      id: `goal-${Date.now()}`,
      title: "新目标",
      description: "",
      status: "active",
    };
    setDraft({ ...draft, goals: [...goals, newGoal] });
  };

  const addMilestone = (goalId: string) => {
    const newMilestone: Milestone = {
      id: `m-${Date.now()}`,
      goal_id: goalId,
      title: "新里程碑",
      description: "",
      status: "todo",
      order: milestones.filter((m) => m.goal_id === goalId).length,
    };
    setDraft({ ...draft, milestones: [...milestones, newMilestone] });
  };

  const addAction = (milestoneId: string) => {
    const newAction: Action = {
      id: `a-${Date.now()}`,
      milestone_id: milestoneId,
      title: "新动作",
      description: "",
      acceptance_criteria: [],
      status: "todo",
    };
    setDraft({ ...draft, actions: [...actions, newAction] });
  };

  const deleteGoal = (goalId: string) => {
    if (!confirm("确定删除此目标？相关的里程碑和动作也将被删除。")) return;
    const goalMilestones = milestones.filter((m) => m.goal_id === goalId).map((m) => m.id);
    setDraft({
      ...draft,
      goals: goals.filter((g) => g.id !== goalId),
      milestones: milestones.filter((m) => m.goal_id !== goalId),
      actions: actions.filter((a) => !goalMilestones.includes(a.milestone_id)),
    });
  };

  const deleteMilestone = (milestoneId: string) => {
    if (!confirm("确定删除此里程碑？相关的动作也将被删除。")) return;
    setDraft({
      ...draft,
      milestones: milestones.filter((m) => m.id !== milestoneId),
      actions: actions.filter((a) => a.milestone_id !== milestoneId),
    });
  };

  const deleteAction = (actionId: string) => {
    setDraft({
      ...draft,
      actions: actions.filter((a) => a.id !== actionId),
    });
  };

  return (
    <div className="goal-v2-panel">
      <div className="panel-header">
        <h2>目标管理</h2>
        <div className="header-actions">
          {editing ? (
            <>
              <button className="btn btn-secondary" onClick={toMarkdown}>
                Markdown
              </button>
              <button className="btn" onClick={() => setEditing(false)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={handleSave}>
                保存
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={() => setEditing(true)}>
              编辑
            </button>
          )}
        </div>
      </div>

      {markdownMode ? (
        <div className="markdown-editor">
          <div className="markdown-toolbar">
            <span className="hint">
              格式: # 目标 / ## 里程碑 / - 关键动作 / - [ ] 验收标准
            </span>
          </div>
          <textarea
            rows={20}
            value={markdownText}
            onChange={(e) => setMarkdownText(e.target.value)}
          />
          {validateMarkdown(markdownText) && (
            <div className="validation-error">{validateMarkdown(markdownText)}</div>
          )}
          <div className="markdown-actions">
            <button className="btn" onClick={() => setMarkdownMode(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={fromMarkdown}
              disabled={!!validateMarkdown(markdownText)}
            >
              解析并应用
            </button>
          </div>
        </div>
      ) : (
        <>
          {editing && (
            <button className="btn btn-add" onClick={addGoal}>
              + 添加目标
            </button>
          )}

          <div className="goals-container">
            {goals.map((goal) => (
              <div key={goal.id} className="goal-section">
                <div className="goal-header">
                  {editing ? (
                    <div className="goal-title-row">
                      <input
                        className="goal-title-input"
                        value={goal.title}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            goals: goals.map((g) =>
                              g.id === goal.id ? { ...g, title: e.target.value } : g
                            ),
                          })
                        }
                      />
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => deleteGoal(goal.id)}
                        title="删除目标"
                      >
                        删除
                      </button>
                    </div>
                  ) : (
                    <h3 className="goal-title">{goal.title}</h3>
                  )}
                  {editing && (
                    <textarea
                      className="goal-desc-input"
                      value={goal.description}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          goals: goals.map((g) =>
                            g.id === goal.id ? { ...g, description: e.target.value } : g
                          ),
                        })
                      }
                      placeholder="目标描述..."
                    />
                  )}
                </div>

                <div className="milestones-row">
                  {getGoalMilestones(goal.id).map((milestone) => (
                    <div
                      key={milestone.id}
                      className={`milestone-card ${milestone.status}`}
                      onClick={() => !editing && setSelectedMilestone(milestone)}
                    >
                      <div className="milestone-header">
                        {editing ? (
                          <input
                            value={milestone.title}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                milestones: milestones.map((m) =>
                                  m.id === milestone.id
                                    ? { ...m, title: e.target.value }
                                    : m
                                ),
                              })
                            }
                          />
                        ) : (
                          <h4>{milestone.title}</h4>
                        )}
                        <div className="milestone-actions">
                          <span className={`status-badge ${milestone.status}`}>
                            {statusLabel(milestone.status)}
                          </span>
                          {editing && (
                            <button
                              className="btn btn-sm btn-danger"
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteMilestone(milestone.id);
                              }}
                              title="删除里程碑"
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>

                      {editing && (
                        <textarea
                          value={milestone.description}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              milestones: milestones.map((m) =>
                                m.id === milestone.id
                                  ? { ...m, description: e.target.value }
                                  : m
                              ),
                            })
                          }
                          placeholder="里程碑描述..."
                        />
                      )}

                      <div className="actions-preview">
                        {getMilestoneActions(milestone.id).map((action) => (
                          <div key={action.id} className="action-item">
                            {editing ? (
                              <>
                                <input
                                  value={action.title}
                                  onChange={(e) =>
                                    setDraft({
                                      ...draft,
                                      actions: actions.map((a) =>
                                        a.id === action.id
                                          ? { ...a, title: e.target.value }
                                          : a
                                      ),
                                    })
                                  }
                                />
                                <button
                                  className="btn btn-xs btn-danger"
                                  onClick={() => deleteAction(action.id)}
                                  title="删除动作"
                                >
                                  ×
                                </button>
                              </>
                            ) : (
                              <span>{action.title}</span>
                            )}
                            {action.acceptance_criteria.length > 0 && (
                              <span className="criteria-count">
                                {action.acceptance_criteria.length} 项验收
                              </span>
                            )}
                          </div>
                        ))}
                        {editing && (
                          <button
                            className="btn btn-sm"
                            onClick={() => addAction(milestone.id)}
                          >
                            + 动作
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {editing && (
                    <button
                      className="btn btn-add-milestone"
                      onClick={() => addMilestone(goal.id)}
                    >
                      + 里程碑
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* 里程碑详情弹窗 */}
      {selectedMilestone && (
        <div className="modal-overlay" onClick={() => setSelectedMilestone(null)}>
          <div className="modal modal-large" onClick={(e) => e.stopPropagation()}>
            <h3>{selectedMilestone.title}</h3>
            <p className="milestone-desc">{selectedMilestone.description}</p>

            <h4>关键动作</h4>
            <div className="actions-detail">
              {getMilestoneActions(selectedMilestone.id).map((action) => (
                <div key={action.id} className="action-detail-card">
                  <h5>{action.title}</h5>
                  {action.description && <p>{action.description}</p>}
                  
                  <div className="acceptance-criteria">
                    <h6>验收标准</h6>
                    {action.acceptance_criteria.length > 0 ? (
                      <ul>
                        {action.acceptance_criteria.map((criterion, idx) => (
                          <li key={idx}>
                            <label className="checkbox-label">
                              <input type="checkbox" />
                              {criterion}
                            </label>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="empty">暂无验收标准</p>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="modal-actions">
              <button className="btn" onClick={() => setSelectedMilestone(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==================== 主应用 ====================

function App() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("overview");

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/api/snapshot");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Snapshot;
        if (!cancelled) {
          setData(json);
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
  }, []);

  const groupedTasks = useMemo(() => {
    const map = new Map<string, Task[]>();
    STATUS_ORDER.forEach((status) => map.set(status, []));
    for (const task of data?.tasks ?? []) {
      if (!map.has(task.status)) map.set(task.status, []);
      map.get(task.status)!.push(task);
    }
    return map;
  }, [data]);

  const refreshData = () => {
    setLoading(true);
    fetch("/api/snapshot")
      .then((r) => r.json())
      .then((json) => {
        setData(json as Snapshot);
        setLoading(false);
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  };

  const saveGoals = async (goalData: GoalManagementV2) => {
    if (!data?.project?.slug) return;
    try {
      const res = await fetch("/api/goal-management-v2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: data.project.slug, data: goalData }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      refreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // ==================== 渲染各标签页 ====================

  const renderOverview = () => (
    <>
      <section className="metrics-grid">
        {Object.entries(data!.status_counts).map(([status, count]) => (
          <article key={status} className={`metric-card status-${status}`}>
            <span>{statusLabel(status)}</span>
            <strong>{count}</strong>
          </article>
        ))}
        <article className="metric-card status-meta">
          <span>并行槽位</span>
          <strong>{data!.parallelism.mode_score}</strong>
        </article>
      </section>

      <section className="two-up">
        <article className="panel">
          <div className="panel-head">
            <h2>协调者</h2>
            <span>{statusLabel(data!.coordinator?.status ?? "idle")}</span>
          </div>
          <div className="simple-list">
            <div className="info-row">
              <strong>本轮目标</strong>
              <span>{data!.coordinator?.objective ?? "not running"}</span>
            </div>
            <div className="info-row">
              <strong>计划文件</strong>
              <span>{data!.coordinator?.plan_file ?? "none"}</span>
            </div>
            <div className="info-row">
              <strong>已应用</strong>
              <span>{String(data!.coordinator?.applied ?? false)}</span>
            </div>
            <div className="info-row">
              <strong>开始时间</strong>
              <span>{formatTimestamp(data!.coordinator?.started_at)}</span>
            </div>
          </div>
        </article>

        <article className="panel">
          <div className="panel-head">
            <h2>流量压力</h2>
          </div>
          <div className="simple-list">
            <div className="info-row">
              <strong>进行中</strong>
              <span>{data!.parallelism.in_progress}</span>
            </div>
            <div className="info-row">
              <strong>就绪</strong>
              <span>{data!.parallelism.ready}</span>
            </div>
            <div className="info-row">
              <strong>阻塞</strong>
              <span>{data!.parallelism.blocked}</span>
            </div>
            <div className="info-row">
              <strong>并行评分</strong>
              <span>{data!.parallelism.mode_score}</span>
            </div>
          </div>
        </article>
      </section>

      <section className="three-up">
        <article className="panel panel-scroll">
          <div className="panel-head">
            <h2>时间线</h2>
            <span>{data!.events.length} 条事件</span>
          </div>
          <div className="timeline">
            {data!.events
              .slice()
              .reverse()
              .map((event, index) => (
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
            <span>{data!.runs.length}</span>
          </div>
          <div className="runs-list">
            {data!.runs.map((run) => (
              <div key={run.task_id} className="run-row">
                <div>
                  <strong>{run.task_id}</strong>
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

        <article className="panel panel-scroll">
          <div className="panel-head">
            <h2>Worktree</h2>
          </div>
          <ul className="simple-list">
            {data!.worktrees.map((wt) => (
              <li key={wt.path}>
                <strong>{wt.branch ?? "detached"}</strong>
                <span>{wt.path}</span>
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
          <pre className="code-block">{data!.git_status.join("\n") || "clean"}</pre>
        </article>
        <article className="panel panel-scroll">
          <div className="panel-head">
            <h2>看板快照</h2>
            <span>runtime board.md</span>
          </div>
          <pre className="code-block">{data!.board_markdown}</pre>
        </article>
      </section>
    </>
  );

  const renderKanban = () => (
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
                <h3>{task.title}</h3>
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
  );

  // ==================== 主渲染 ====================

  return (
    <div className="admin-shell">
      <header className="hero">
        <div>
          <p className="eyebrow">ForgeFlow</p>
          <h1>Mission Control</h1>
          <p className="hero-copy">
            多 Agent 协作研发控制平面 · {data?.project?.name ?? "unknown"}
          </p>
          <p className="hero-copy">时区：{DISPLAY_TIME_ZONE}</p>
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

      <nav className="tab-nav">
        <TabButton active={activeTab === "overview"} onClick={() => setActiveTab("overview")}>
          概览
        </TabButton>
        <TabButton active={activeTab === "goals"} onClick={() => setActiveTab("goals")}>
          目标管理
        </TabButton>
        <TabButton active={activeTab === "kanban"} onClick={() => setActiveTab("kanban")}>
          任务看板
        </TabButton>
        <TabButton active={activeTab === "agents"} onClick={() => setActiveTab("agents")}>
          Agent 配置
        </TabButton>
      </nav>

      {loading && <section className="panel">Loading snapshot…</section>}
      {error && <section className="panel error">Error: {error}</section>}

      {data && (
        <>
          {activeTab === "overview" && renderOverview()}
          
          {activeTab === "goals" && (
            <GoalManagementV2Panel
              data={data.goal_management || { goals: [], milestones: [], actions: [], current_goal_id: "", current_milestone_id: "" }}
              onSave={saveGoals}
            />
          )}
          
          {activeTab === "kanban" && renderKanban()}
          
          {activeTab === "agents" && (
            <AgentConfigPanel
              agents={data.agents || []}
              onRefresh={refreshData}
            />
          )}
        </>
      )}
    </div>
  );
}

export default App;
