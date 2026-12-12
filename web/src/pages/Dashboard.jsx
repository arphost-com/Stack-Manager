import { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { projects, projectsForSource, jobs, jobsForSource, skills as skillsApi, system, systemForSource, registries, agents as agentsApi, schedules as schedulesApi, metrics as metricsApi, backup as backupApi, backupForSource, updates as updatesApi, updatesForSource } from '../api/client';
import { useFollowingScroll } from '../hooks/useFollowingScroll';
import { projectState, projectStateTone } from '../utils/projectState';
import { canRunImageUpdate, canRunProjectAction, projectActionBlockedReason, updateStatusLabel, updateStatusTone } from '../utils/updateEligibility';
import { DEFAULT_MANUAL_ACTION_TIMEOUT_SECONDS } from '../utils/manualActionTimeout';
import ProjectActionButton from '../components/ProjectActionButton.js';
import PortConflictWarning from '../components/PortConflictWarning.js';

// outputTail keeps the last lines of a failed action's output. The reason a
// run failed (for example the post-update verification) is at the end, below
// pages of compose progress that used to push it out of the small box.
const OUTPUT_TAIL_LINES = 25;
function outputTail(output, lines = OUTPUT_TAIL_LINES) {
  const all = String(output || '').replace(/\s+$/, '').split('\n');
  if (all.length <= lines) return all.join('\n');
  return `... ${all.length - lines} earlier lines hidden ...\n` + all.slice(-lines).join('\n');
}

// GPU passthrough deploy block + a toggle that injects/removes it in a compose
// (same behaviour as the Stack Catalog checkbox). Anchors on the first
// "restart: unless-stopped", so in a multi-service stack it targets the first
// service (e.g. ollama in OpenBrain) — the one that needs the GPU.
const GPU_DEPLOY_SNIPPET = '    deploy:\n      resources:\n        reservations:\n          devices:\n            - driver: nvidia\n              count: all\n              capabilities: [gpu]\n';
const composeHasGpu = (compose) => (compose || '').includes('capabilities: [gpu]');
const applyGpuToCompose = (compose, enable) => {
  const has = composeHasGpu(compose);
  if (enable && !has) return compose.replace(/(restart:\s*unless-stopped\n)/, '$1' + GPU_DEPLOY_SNIPPET);
  if (!enable && has) return compose.replace(GPU_DEPLOY_SNIPPET, '');
  return compose;
};

// Client-side snapshot cache so the Dashboard paints the last-known state
// immediately on mount, then refreshes in the background. Keyed by the
// filter combo so include-inactive / running-only don't leak into each other.
const SNAPSHOT_VERSION = 3;
const snapshotKey = (filters, source) => `cm_dashboard_v${SNAPSHOT_VERSION}_${source || 'all'}_${filters.includeInactive ? 1 : 0}_${filters.runningOnly ? 1 : 0}`;
const readSnapshot = (filters, source) => {
  try {
    const raw = localStorage.getItem(snapshotKey(filters, source));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
};
const writeSnapshot = (filters, source, data) => {
  try { localStorage.setItem(snapshotKey(filters, source), JSON.stringify({ ...data, cached_at: Date.now() })); } catch {}
};

const ACTIONS = [
  { key: 'update', label: 'Update', title: 'Pull newer images, then recreate containers. Projects with update hooks run only their hook.' },
  { key: 'pull', label: 'Pull', title: 'Download newer images without recreating containers.' },
  { key: 'up', label: 'Start', title: 'Start selected projects and apply changes to their Compose settings.' },
  { key: 'restart', label: 'Restart', title: 'Restart currently created containers.' },
  { key: 'down', label: 'Stop', title: 'Stop selected projects and remove their containers.' },
];

const PRUNE_MODES = [
  { key: 'safe', label: 'Safe: images, networks, volumes', title: 'Prune unused images, networks, and volumes using the safest Stack Manager prune mode.' },
  { key: 'system', label: 'System prune', title: 'Run docker system prune for unused containers, networks, images, and build cache.' },
  { key: 'system-all', label: 'System prune --all --volumes', title: 'Run docker system prune --all --volumes. This is the broadest cleanup option.' },
  { key: 'images', label: 'Images --all', title: 'Remove unused Docker images, including unreferenced tagged images.' },
  { key: 'volumes', label: 'Volumes', title: 'Remove unused Docker volumes.' },
  { key: 'networks', label: 'Networks', title: 'Remove unused Docker networks.' },
  { key: 'builder', label: 'Builder cache --all', title: 'Remove Docker build cache.' },
];

const projectSelectionKey = (project) => `${project.source_host || 'local'}:${project.name}`;
const projectActionKey = (project, action) => `${projectSelectionKey(project)}:${action}`;

// Small inline icons so the selector reads at a glance without an icon lib.
function ServerIcon({ kind, className = 'h-4 w-4' }) {
  if (kind === 'all') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.5 2.5 3.5 5.7 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.7-3.5-9s1-6.5 3.5-9z" />
      </svg>
    );
  }
  if (kind === 'local') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <rect x="3" y="4" width="18" height="7" rx="1.5" />
        <rect x="3" y="13" width="18" height="7" rx="1.5" />
        <path d="M7 7.5h.01M7 16.5h.01" />
      </svg>
    );
  }
  // agent
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 2v6M9 8h6M8 8v3a4 4 0 0 0 8 0V8" />
      <path d="M12 15v3a3 3 0 0 0 3 3h3" />
    </svg>
  );
}

// Custom server-filter dropdown. Replaces a bare <select> with an icon-led
// control + popover so the active scope (controller vs a named agent) is
// obvious at a glance. projects is already scoped to the current selection,
// so the count reflects the active server only.
function ServerSelector({ value, onChange, agents = [], projects = [], selfName }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const localLabel = selfName || (typeof window !== 'undefined' && window.location?.hostname) || 'localhost';
  const options = [
    { key: 'all', kind: 'all', label: 'All Servers', sub: 'Controller and every agent' },
    { key: 'local', kind: 'local', label: localLabel, self: true, sub: 'Local controller host' },
    ...agents.map(a => ({
      key: a.name,
      kind: 'agent',
      label: a.name,
      sub: a.base_url || (a.mode === 'callback' ? 'Check-in agent' : 'Remote agent'),
      enabled: a.enabled !== false,
    })),
  ];
  const active = options.find(o => o.key === value) || options[0];
  const tint = active.kind === 'all' ? 'bg-blue-100 text-blue-700'
    : active.kind === 'local' ? 'bg-green-100 text-green-800'
    : 'bg-violet-100 text-violet-800';

  return (
    <div className="relative inline-block" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Filter projects by server. Choose the controller, all servers, or a specific agent."
        className="group inline-flex items-center gap-2.5 rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-2.5 shadow-sm transition-all duration-75 hover:bg-gray-50 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        <span className={`flex h-7 w-7 items-center justify-center rounded-md ${tint}`}>
          <ServerIcon kind={active.kind} />
        </span>
        <span className="flex flex-col items-start leading-tight">
          <span className="text-[10px] font-medium uppercase tracking-wide text-gray-500">Server</span>
          <span className="flex items-baseline gap-1">
            <span className="max-w-[160px] truncate text-sm font-semibold text-gray-900">{active.label}</span>
            {active.self && <span className="text-[10px] font-normal text-gray-400">(This Server)</span>}
          </span>
        </span>
        <span className="ml-1 inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-700">{projects.length}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 text-gray-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="absolute left-0 top-full z-[60] mt-2 w-72 overflow-hidden rounded-lg border border-gray-200 bg-white p-1.5 shadow-xl" role="listbox">
          <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Filter by server</div>
          {options.map((o, i) => {
            const isActive = o.key === value;
            const rowTint = o.kind === 'all' ? 'bg-blue-100 text-blue-700'
              : o.kind === 'local' ? 'bg-green-100 text-green-800'
              : 'bg-violet-100 text-violet-800';
            return (
              <div key={o.key}>
                {o.kind === 'agent' && i > 0 && options[i - 1].kind !== 'agent' && (
                  <div className="mx-2 my-1 border-t border-gray-100" />
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onClick={() => { onChange(o.key); setOpen(false); }}
                  className={`flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors ${isActive ? 'bg-gray-100' : 'hover:bg-gray-100'}`}
                >
                  <span className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md ${rowTint}`}>
                    <ServerIcon kind={o.kind} className="h-4 w-4" />
                  </span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="flex items-center gap-1.5">
                      <span className={`truncate text-sm font-semibold ${isActive ? 'text-blue-700' : 'text-gray-900'}`}>{o.label}</span>
                      {o.self && <span className="flex-shrink-0 text-[10px] font-normal text-gray-400">(This Server)</span>}
                      {o.kind === 'agent' && (
                        <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${o.enabled ? 'bg-green-500' : 'bg-gray-300'}`} title={o.enabled ? 'Enabled' : 'Disabled'} />
                      )}
                    </span>
                    <span className="truncate text-xs text-gray-500">{o.sub}</span>
                  </span>
                  {isActive && (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="ml-auto h-4 w-4 flex-shrink-0 text-blue-600">
                      <path d="M20 6L9 17l-5-5" />
                    </svg>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function Dashboard({ initialTab = 'projects' }) {
  // Initial state hydrates from localStorage snapshot when one exists so
  // the page paints instantly on a return visit.
  const initialFilters = { includeInactive: true, runningOnly: false, query: '' };
  const initialServerSource = (() => {
    try { return localStorage.getItem('cm_server_source') || 'local'; } catch { return 'local'; }
  })();
  const initialSnapshot = readSnapshot(initialFilters, initialServerSource);
  const [projectList, setProjectList] = useState(initialSnapshot?.projectList || []);
  const [skillList, setSkillList] = useState(initialSnapshot?.skillList || []);
  const [agentList, setAgentList] = useState(initialSnapshot?.agentList || []);
  const [scheduleList, setScheduleList] = useState(initialSnapshot?.scheduleList || []);
  const [metricsSummary, setMetricsSummary] = useState(initialSnapshot?.metricsSummary || null);
  const [metricsHistory, setMetricsHistory] = useState(initialSnapshot?.metricsHistory || []);
  const [backupList, setBackupList] = useState(initialSnapshot?.backupList || []);
  const [backupDestinations, setBackupDestinations] = useState(initialSnapshot?.backupDestinations || []);
  const [backupSchedules, setBackupSchedules] = useState(initialSnapshot?.backupSchedules || []);
  const [backupScopeWarning, setBackupScopeWarning] = useState(initialSnapshot?.backupScopeWarning || '');
  const normalizedInitialTab = initialTab === 'updates' ? 'projects' : initialTab;
  const [mainTab, setMainTab] = useState(normalizedInitialTab);
  useEffect(() => setMainTab(normalizedInitialTab), [normalizedInitialTab]);
  const [serverSource, setServerSource] = useState(initialServerSource);
  const [serverName, setServerName] = useState('');
  const [loading, setLoading] = useState(!initialSnapshot);
  const [refreshing, setRefreshing] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  // Tracks in-flight actions so the specific button that was clicked can show
  // a spinner and disabled state instead of leaving the user guessing.
  // Keys: `${project}:${action}` for per-row; `bulk:${action}` for bulk bar.
  const [pendingActions, setPendingActions] = useState(new Set());
  const markPending = (key, on) => setPendingActions(prev => {
    const next = new Set(prev);
    if (on) next.add(key); else next.delete(key);
    return next;
  });
  const isPending = (key) => pendingActions.has(key);

  // When a specific remote server (peer/inbound agent) is selected in the
  // dropdown, dashboard commands target THAT server: bulk actions, create, and
  // prune are routed through its agent-proxy. 'all' and 'local' stay local.
  const commandAgent = (serverSource && serverSource !== 'all' && serverSource !== 'local')
    ? agentList.find(a => a.name === serverSource && a.base_url)
    : null;
  const cmdProjects = commandAgent ? projectsForSource(commandAgent.id) : projects;
  const cmdJobs = commandAgent ? jobsForSource(commandAgent.id) : jobs;
  const cmdSystem = commandAgent ? systemForSource(commandAgent.id) : system;
  const cmdUpdates = commandAgent ? updatesForSource(commandAgent.id) : updatesApi;
  const cmdTargetLabel = commandAgent ? ` on ${commandAgent.name}` : '';
  const directAgentByName = (name) => agentList.find(a => a.name === name && a.base_url);
  const peerByName = (name, list = agentList) => list.find(a => a.name === name && a.mode === 'peer' && a.base_url);
  const backupAPIForSource = (source, list = agentList) => {
    if (!source || source === 'local') return { api: backupApi, label: 'This server' };
    const peer = peerByName(source, list);
    return peer ? { api: backupForSource(peer.id), label: peer.name } : null;
  };
  const apiForSource = (source) => {
    if (!source || source === 'local') {
      return { projects, jobs, updates: updatesApi, label: '' };
    }
    const agent = directAgentByName(source);
    if (!agent) return null;
    return {
      projects: projectsForSource(agent.id),
      jobs: jobsForSource(agent.id),
      updates: updatesForSource(agent.id),
      label: ` on ${agent.name}`,
    };
  };
  const apiForProject = (project) => {
    if (serverSource !== 'all') {
      return { projects: cmdProjects, jobs: cmdJobs, updates: cmdUpdates, label: cmdTargetLabel };
    }
    return apiForSource(project?.source_host || 'local');
  };
  const [error, setError] = useState(null);
  const [actionResult, setActionResult] = useState(null);
  const [selected, setSelected] = useState([]);
  const [filters, setFilters] = useState(initialFilters);
  const [quickFilter, setQuickFilter] = useState('all');
  const [updatePageSize, setUpdatePageSize] = useState(10);
  const [updatePage, setUpdatePage] = useState(1);
  const [timeout, setTimeoutValue] = useState(DEFAULT_MANUAL_ACTION_TIMEOUT_SECONDS);
  const [pruneMode, setPruneMode] = useState('safe');
  const [showPruneMenu, setShowPruneMenu] = useState(false);
  const pruneMenuRef = useRef(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    compose_content: 'services:\n  app:\n    image: nginx:stable\n    restart: unless-stopped\n',
    env_content: '',
    run_as_uid: '',
    run_as_gid: '',
    enforce_user: false,
    inactive: false,
    overwrite: false,
  });
  const [registryForm, setRegistryForm] = useState({ registry: '', username: '', password: '' });
  const [agentForm, setAgentForm] = useState({ name: '', base_url: '', token: '', enabled: true });
  const [scheduleForm, setScheduleForm] = useState({
    id: 0,
    agent_id: '',
    project: '',
    action: 'update',
    enabled: true,
    cadence: 'daily',
    time_of_day: '03:00',
    day_of_week: 6,
    day_of_month: 1,
    interval_minutes: 1440,
    timeout_seconds: 300,
  });
  const [selectedBackupProjects, setSelectedBackupProjects] = useState([]);
  const [selectedBackupDestinations, setSelectedBackupDestinations] = useState([]);
  const [backupScheduleForm, setBackupScheduleForm] = useState({
    id: 0,
    name: '',
    projects: [],
    all_projects: true,
    destination_ids: [],
    enabled: true,
    interval_minutes: 1440,
    cadence: 'daily',
    time_of_day: '03:00',
    day_of_week: 6,
    day_of_month: 1,
  });

  // Force the server to re-discover projects + refresh the Redis cache, then
  // re-fetch the dashboard. Use when container state changed on the host
  // (e.g. compose up/down/restart outside the UI) and the dashboard is
  // still showing the stale cached snapshot.
  const forceRefresh = async () => {
    setRefreshing(true);
    try {
      await metricsApi.refresh();
    } catch (err) {
      // metrics/refresh failure isn't fatal — still try to re-fetch below.
    }
    await fetchData({ background: true });
  };

  const loadBackupSource = async (source, agents) => {
    const scoped = backupAPIForSource(source, agents);
    if (!scoped) throw new Error(`${source} does not expose controller backup APIs`);
    const [backupsRes, destinationsRes, schedulesRes] = await Promise.all([
      scoped.api.list(),
      scoped.api.destinations(),
      scoped.api.schedules(),
    ]);
    const agent = source === 'local' ? null : peerByName(source, agents);
    const tag = (items) => (items || []).map(item => ({
      ...item,
      source_host: source,
      source_agent_id: agent?.id || null,
    }));
    return {
      backups: tag(backupsRes.data),
      destinations: tag(destinationsRes.data),
      schedules: tag(schedulesRes.data),
    };
  };

  const loadBackupData = async (source, agents) => {
    const sources = source === 'all'
      ? ['local', ...agents.filter(agent => agent.mode === 'peer' && agent.base_url).map(agent => agent.name)]
      : [source];
    const results = await Promise.allSettled(sources.map(item => loadBackupSource(item, agents)));
    const merged = { backups: [], destinations: [], schedules: [], warnings: [] };
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        merged.backups.push(...result.value.backups);
        merged.destinations.push(...result.value.destinations);
        merged.schedules.push(...result.value.schedules);
      } else {
        merged.warnings.push(`${sources[index]}: ${result.reason?.message || 'backup data unavailable'}`);
      }
    });
    return merged;
  };

  const fetchData = async ({ background = false } = {}) => {
    try {
      if (background) setRefreshing(true); else setLoading(true);
      const agentRes = await agentsApi.list();
      const freshAgents = agentRes.data || [];
      const [projRes, skillRes, scheduleRes, metricsRes, historyRes, backupData] = await Promise.all([
        projects.list({ include_inactive: filters.includeInactive ? 'true' : 'false', running_only: filters.runningOnly ? 'true' : 'false', source: serverSource }),
        skillsApi.list(),
        schedulesApi.list(),
        metricsApi.summary(),
        metricsApi.history(24),
        loadBackupData(serverSource, freshAgents),
      ]);
      const fresh = {
        projectList: projRes.data || [],
        skillList: skillRes.data || [],
        agentList: freshAgents,
        scheduleList: scheduleRes.data || [],
        metricsSummary: metricsRes.data || null,
        metricsHistory: historyRes.data || [],
        backupList: backupData.backups,
        backupDestinations: backupData.destinations,
        backupSchedules: backupData.schedules,
        backupScopeWarning: backupData.warnings.join('; '),
      };
      setProjectList(fresh.projectList);
      setSkillList(fresh.skillList);
      setAgentList(fresh.agentList);
      setScheduleList(fresh.scheduleList);
      setMetricsSummary(fresh.metricsSummary);
      setMetricsHistory(fresh.metricsHistory);
      setBackupList(fresh.backupList);
      setBackupDestinations(fresh.backupDestinations);
      setBackupSchedules(fresh.backupSchedules);
      setBackupScopeWarning(fresh.backupScopeWarning);
      writeSnapshot(filters, serverSource, fresh);
      setError(null);
    } catch (err) {
      // Preserve cached data on background failures so a blip doesn't blank the page.
      if (!background) setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // On mount (or filter change) do a background refresh if we already have
  // cached data, otherwise show the loading state.
  useEffect(() => {
    const snapshot = readSnapshot(filters, serverSource);
    if (snapshot) {
      setProjectList(snapshot.projectList || []);
      setSkillList(snapshot.skillList || []);
      setAgentList(snapshot.agentList || []);
      setScheduleList(snapshot.scheduleList || []);
      setMetricsSummary(snapshot.metricsSummary || null);
      setMetricsHistory(snapshot.metricsHistory || []);
      setBackupList(snapshot.backupList || []);
      setBackupDestinations(snapshot.backupDestinations || []);
      setBackupSchedules(snapshot.backupSchedules || []);
      setBackupScopeWarning(snapshot.backupScopeWarning || '');
      fetchData({ background: true });
    } else {
      fetchData();
    }
  }, [filters.includeInactive, filters.runningOnly, serverSource]);

  useEffect(() => {
    system.info().then(r => setServerName(r.data?.server_name || '')).catch(() => {});
  }, []);

  useEffect(() => {
    if (!showPruneMenu) return undefined;
    const onDown = (e) => { if (pruneMenuRef.current && !pruneMenuRef.current.contains(e.target)) setShowPruneMenu(false); };
    const onKey = (e) => { if (e.key === 'Escape') setShowPruneMenu(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [showPruneMenu]);

  const filteredProjects = projectList.filter((p) => {
    const q = filters.query.trim().toLowerCase();
    if (q && !p.name.toLowerCase().includes(q) && !p.dir.toLowerCase().includes(q)) return false;
    if (quickFilter === 'running') return projectState(p) === 'running';
    if (quickFilter === 'inactive') return p.inactive;
    if (quickFilter === 'no_updates') return p.update_policy?.effective_policy === 'no_updates';
    if (quickFilter === 'updates_available') return canRunImageUpdate(p);
    if (quickFilter === 'registry') return (p.image_sources || []).some(s => s.source_type === 'registry');
    if (quickFilter === 'custom') return (p.image_sources || []).some(s => s.source_type === 'custom');
    return true;
  });

  const running = projectList.filter(p => projectState(p) === 'running').length;
  const inactive = projectList.filter(p => p.inactive).length;
  const noUpdates = projectList.filter(p => p.update_policy?.effective_policy === 'no_updates').length;
  const customServices = projectList.reduce((sum, p) => sum + (p.image_sources || []).filter(s => s.source_type === 'custom').length, 0);
  const registryServices = projectList.reduce((sum, p) => sum + (p.image_sources || []).filter(s => s.source_type === 'registry').length, 0);
  const availableUpdateProjects = projectList.filter(canRunImageUpdate);
  const updateNoticeProjects = projectList.filter(p => !p.controller && p.update_status?.checked && (
    p.update_status?.available || p.update_status?.error || (p.update_status?.images || []).some(check => check.error)
  ));
  const updatePageCount = Math.max(1, Math.ceil(updateNoticeProjects.length / updatePageSize));
  const updatePageSafe = Math.min(updatePage, updatePageCount);
  const pagedUpdateProjects = updateNoticeProjects.slice((updatePageSafe - 1) * updatePageSize, updatePageSafe * updatePageSize);

  const setSummaryFilter = (filter) => {
    setQuickFilter(filter);
    if (filter === 'running') {
      setFilters({ ...filters, includeInactive: true, runningOnly: false });
    } else if (filter === 'inactive') {
      setFilters({ ...filters, includeInactive: true, runningOnly: false });
    }
    setSelected([]);
  };

  const runAction = async (project, action) => {
    const name = typeof project === 'string' ? project : project.name;
    const key = typeof project === 'string' ? `local:${name}:${action}` : projectActionKey(project, action);
    const scoped = typeof project === 'string'
      ? { projects: cmdProjects, jobs: cmdJobs, label: cmdTargetLabel }
      : apiForProject(project);
    if (!scoped) {
      setActionResult({ label: `${action} ${name}`, status: 'error', error: `Cannot route ${action} for ${project.source_host || 'unknown source'}.` });
      return;
    }
    markPending(key, true);
    try {
      const res = await scoped.projects.startJob(name, action, timeout);
      setActionResult({ label: `${action} ${name}${scoped.label}`, status: 'running', job: res.data });
      pollJob(res.data.id, `${action} ${name}${scoped.label}`, key, scoped.jobs);
    } catch (err) {
      setActionResult({ label: `${action} ${name}${scoped.label}`, status: 'error', error: err.message });
      markPending(key, false);
    }
  };

  const dismissUpdateNotice = async (project) => {
    const scoped = apiForProject(project);
    if (!scoped) {
      setActionResult({ label: `dismiss ${project.name}`, status: 'error', error: 'Cannot route this project to its owning server.' });
      return;
    }
    try {
      await scoped.projects.dismissUpdate(project.name);
      setActionResult({ label: `dismiss ${project.name}${scoped.label}`, status: 'done', result: { output: 'Update notice dismissed. It may return after a future update check.' } });
      await fetchData({ background: true });
    } catch (err) {
      setActionResult({ label: `dismiss ${project.name}${scoped.label}`, status: 'error', error: err.message });
    }
  };

  // waitForJob resolves with the finished job. A failed poll is retried a few
  // times because the dashboard restarts briefly when Stack Manager updates.
  const waitForJob = async (jobId, jobApi = jobs) => {
    let misses = 0;
    for (;;) {
      await new Promise(resolve => window.setTimeout(resolve, 1500));
      try {
        const res = await jobApi.get(jobId);
        misses = 0;
        if (res.data.status !== 'running') return res.data;
      } catch (err) {
        misses += 1;
        if (misses >= 5) throw err;
      }
    }
  };

  const pollJob = (jobId, label, pendingKey, jobApi = jobs) => {
    const tick = async () => {
      try {
        const res = await jobApi.get(jobId);
        const job = res.data;
        setActionResult({ label, status: job.status === 'running' ? 'running' : job.success ? 'done' : 'error', job });
        if (job.status === 'running') {
          window.setTimeout(tick, 1500);
        } else {
          if (pendingKey) markPending(pendingKey, false);
          fetchData();
        }
      } catch (err) {
        setActionResult({ label, status: 'error', error: err.message });
        if (pendingKey) markPending(pendingKey, false);
      }
    };
    window.setTimeout(tick, 750);
  };

  const runBulk = async (action) => {
    if (serverSource === 'all') {
      setActionResult({ label: `bulk ${action}`, status: 'error', error: 'All Servers is an aggregate view. Select one server before changing projects.' });
      return;
    }
    const key = `bulk:${action}`;
    const targetProjects = selected.length > 0 ? projectList.filter(p => selected.includes(projectSelectionKey(p))) : filteredProjects;
    const runnableTargets = targetProjects.filter(project => canRunProjectAction(project, action));
    if (runnableTargets.length === 0) {
      setActionResult({ label: `bulk ${action}`, status: 'error', error: action === 'update' ? 'No projects eligible for Update. Check the update policy; Stack Manager uses Settings > Update.' : action === 'pull' ? 'No projects eligible for Pull. Stack Manager uses Settings > Update.' : 'No projects selected.' });
      return;
    }
    // Confirm disruptive bulk actions. `down` stops containers; `restart`
    // bounces them. When nothing is explicitly checked, targets defaults to the
    // whole filtered list, so a single click could hit every project — spell out
    // the count and whether it's an implicit select-all.
    const implicitAll = selected.length === 0;
    if (action === 'down' || action === 'restart') {
      const verb = action === 'down' ? 'Stop (compose down)' : 'Restart';
      const scope = implicitAll ? `all ${runnableTargets.length}` : `${runnableTargets.length} selected`;
      if (!window.confirm(`${verb} ${scope} project${runnableTargets.length === 1 ? '' : 's'}?${implicitAll ? '\n\nNothing is checked, so this applies to every project in the current view.' : ''}`)) return;
    }
    markPending(key, true);
    try {
      setActionResult({ label: `${action} ${runnableTargets.length} project${runnableTargets.length === 1 ? '' : 's'}${cmdTargetLabel}`, status: 'running' });
      const groups = runnableTargets.reduce((acc, project) => {
        const source = serverSource === 'all' ? (project.source_host || 'local') : 'selected';
        if (!acc[source]) acc[source] = [];
        acc[source].push(project.name);
        return acc;
      }, {});
      const results = [];
      for (const [source, names] of Object.entries(groups)) {
        const scoped = source === 'selected' ? { projects: cmdProjects } : apiForSource(source);
        if (!scoped) {
          results.push({ project: source, action, success: false, exit_code: -1, output: `Cannot route ${names.length} project${names.length === 1 ? '' : 's'} on this server.` });
          continue;
        }
        try {
          const res = await scoped.projects.bulk(action, { projects: names, timeout: timeout || 300 });
          for (const item of (res.data?.results || [])) {
            results.push({ ...item, project: source === 'selected' ? item.project : `${source}: ${item.project}` });
          }
        } catch (err) {
		  if (Array.isArray(err.data?.results)) {
			for (const item of err.data.results) {
			  results.push({ ...item, project: source === 'selected' ? item.project : `${source}: ${item.project}` });
			}
		  } else {
			results.push({ project: source, action, success: false, exit_code: -1, output: err.message });
		  }
        }
      }
      const failed = results.filter(item => !item.success).length;
      setActionResult({
        label: `bulk ${action}${cmdTargetLabel}`,
        status: failed ? 'error' : 'done',
        result: { results, total: results.length, success: results.length - failed, failed },
        error: failed ? `${failed} action${failed === 1 ? '' : 's'} failed.` : undefined,
      });
      setSelected([]);
      fetchData();
    } catch (err) {
      setActionResult({ label: `bulk ${action}`, status: 'error', error: err.message });
    } finally {
      markPending(key, false);
    }
  };

  const runListedUpdates = async () => {
    if (serverSource === 'all') {
      setActionResult({ label: 'update all', status: 'error', error: 'All Servers is an aggregate view. Select one server before updating projects.' });
      return;
    }
    const key = 'bulk:update-listed';
    if (availableUpdateProjects.length === 0) {
      setActionResult({ label: 'update all', status: 'error', error: 'No projects have available updates.' });
      return;
    }
    markPending(key, true);
    try {
      setActionResult({ label: `update all ${availableUpdateProjects.length} project${availableUpdateProjects.length === 1 ? '' : 's'}${cmdTargetLabel}`, status: 'running' });
      const groups = availableUpdateProjects.reduce((acc, project) => {
        const source = serverSource === 'all' ? (project.source_host || 'local') : 'selected';
        if (!acc[source]) acc[source] = [];
        acc[source].push(project.name);
        return acc;
      }, {});
      const results = [];
      for (const [source, names] of Object.entries(groups)) {
        const scoped = source === 'selected' ? { projects: cmdProjects, jobs: cmdJobs } : apiForSource(source);
        if (!scoped) {
          results.push({ project: source, action: 'update', success: false, exit_code: -1, output: `Cannot route ${names.length} project${names.length === 1 ? '' : 's'} on this server.` });
          continue;
        }
        // Each project updates as its own tracked job. The old single bulk
        // request had to finish inside one 5 minute HTTP request, and forced a
        // 300 second limit on every update even though 0 means no limit.
        for (const name of names) {
          const shown = source === 'selected' ? name : `${source}: ${name}`;
          setActionResult({ label: `update all${cmdTargetLabel}: updating ${shown} (${results.length + 1} of ${availableUpdateProjects.length})`, status: 'running' });
          try {
            const started = await scoped.projects.startJob(name, 'update', timeout);
            const job = await waitForJob(started.data.id, scoped.jobs);
            results.push({ project: shown, action: 'update', success: !!job.success, exit_code: job.exit_code, output: job.output || job.error || '' });
          } catch (err) {
            results.push({ project: shown, action: 'update', success: false, exit_code: -1, output: err.message });
          }
        }
      }
      const failed = results.filter(item => !item.success).length;
      setActionResult({
        label: `update all${cmdTargetLabel}`,
        status: failed ? 'error' : 'done',
        result: { results, total: results.length, success: results.length - failed, failed },
        error: failed ? `${failed} update action${failed === 1 ? '' : 's'} failed.` : undefined,
      });
      fetchData();
    } catch (err) {
      setActionResult({ label: 'update all', status: 'error', error: err.message });
    } finally {
      markPending(key, false);
    }
  };

  const checkUpdates = async () => {
    setCheckingUpdates(true);
    try {
      setActionResult({ label: `check updates${cmdTargetLabel}`, status: 'running' });
      if (serverSource === 'all') {
        const sources = Array.from(new Set(projectList.map(p => p.source_host || 'local')));
        if (sources.length === 0) sources.push('local');
        const results = [];
        const failures = [];
        for (const source of sources) {
          const scoped = apiForSource(source);
          if (!scoped) {
            failures.push(`${source}: cannot route update check`);
            continue;
          }
          try {
            const res = await scoped.updates.check();
            const count = res.data?.count || 0;
            const detail = res.data?.message || `${count} update${count === 1 ? '' : 's'} available`;
            results.push(`${source}: ${detail}`);
          } catch (err) {
            failures.push(`${source}: ${err.message}`);
          }
        }
        setActionResult({
          label: 'check updates on all servers',
          status: failures.length ? 'error' : 'done',
          result: { output: [...results, ...failures].join('\n') },
          error: failures.length ? `${failures.length} source${failures.length === 1 ? '' : 's'} failed.` : undefined,
        });
      } else {
        const res = await cmdUpdates.check();
        const count = res.data?.count || 0;
        const output = res.data?.message || `${count} update${count === 1 ? '' : 's'} available.`;
        setActionResult({ label: `check updates${cmdTargetLabel}`, status: 'done', result: { ...res.data, output } });
      }
      await fetchData({ background: true });
    } catch (err) {
      setActionResult({ label: `check updates${cmdTargetLabel}`, status: 'error', error: err.message });
    } finally {
      setCheckingUpdates(false);
    }
  };

  const deleteProject = async (project) => {
    const confirmName = window.prompt(`Type ${project.name} to delete the whole project directory.`);
    if (confirmName !== project.name) {
      setActionResult({ label: `delete ${project.name}`, status: 'error', error: 'Project name confirmation did not match.' });
      return;
    }
    const scoped = apiForProject(project);
    if (!scoped) {
      setActionResult({ label: `delete ${project.name}`, status: 'error', error: `Cannot route delete for ${project.source_host || 'unknown source'}.` });
      return;
    }
    try {
      setActionResult({ label: `delete ${project.name}${scoped.label}`, status: 'running' });
      const res = await scoped.projects.delete(project.name, { confirm_name: confirmName, stop_first: true });
      setActionResult({ label: `delete ${project.name}${scoped.label}`, status: 'done', result: res.data });
      setSelected(selected.filter(key => key !== projectSelectionKey(project)));
      fetchData();
    } catch (err) {
      setActionResult({ label: `delete ${project.name}${scoped.label}`, status: 'error', error: err.message, result: err.data });
      // Refresh the list too - if the delete partially succeeded (compose down
      // fine but RemoveAll failed halfway, or the underlying directory is
      // already gone as when compose-manager was cleaned up out-of-band) the
      // cached list would still show the stale row.
      fetchData();
    }
  };

  const createProject = async (event) => {
    event.preventDefault();
    try {
      setActionResult({ label: `create ${createForm.name}${cmdTargetLabel}`, status: 'running' });
      await cmdProjects.create(createForm);
      setActionResult({ label: `create ${createForm.name}${cmdTargetLabel}`, status: 'done' });
      setShowCreate(false);
      setCreateForm({ ...createForm, name: '', env_content: '' });
      fetchData();
    } catch (err) {
      setActionResult({ label: `create ${createForm.name}`, status: 'error', error: err.message });
    }
  };

  const saveSchedule = async (event) => {
    event.preventDefault();
    const body = {
      id: Number(scheduleForm.id) || undefined,
      agent_id: scheduleForm.agent_id ? Number(scheduleForm.agent_id) : null,
      project: scheduleForm.project,
      action: scheduleForm.action,
      enabled: scheduleForm.enabled,
      cadence: scheduleForm.cadence,
      time_of_day: scheduleForm.time_of_day,
      day_of_week: Number(scheduleForm.day_of_week),
      day_of_month: Number(scheduleForm.day_of_month),
      interval_minutes: Number(scheduleForm.interval_minutes),
      timeout_seconds: Number(scheduleForm.timeout_seconds),
    };
    try {
      setActionResult({ label: 'save schedule', status: 'running' });
      const res = await schedulesApi.save(body);
      setActionResult({ label: 'save schedule', status: 'done', result: res.data });
      setScheduleForm({ ...scheduleForm, id: 0, project: '' });
      fetchData();
    } catch (err) {
      setActionResult({ label: 'save schedule', status: 'error', error: err.message });
    }
  };

  const editSchedule = (schedule) => {
    setScheduleForm({
      id: schedule.id,
      agent_id: schedule.agent_id || '',
      project: schedule.project,
      action: schedule.action || 'update',
      enabled: Boolean(schedule.enabled),
      cadence: schedule.cadence || 'interval',
      time_of_day: schedule.time_of_day || '03:00',
      day_of_week: schedule.day_of_week ?? 6,
      day_of_month: schedule.day_of_month ?? 1,
      interval_minutes: schedule.interval_minutes || 1440,
      timeout_seconds: schedule.timeout_seconds ?? 300,
    });
  };

  const runSchedule = async (schedule) => {
    try {
      setActionResult({ label: `run schedule ${schedule.project}`, status: 'running' });
      const res = await schedulesApi.run(schedule.id);
      setActionResult({ label: `run schedule ${schedule.project}`, status: 'done', result: res.data });
      fetchData();
    } catch (err) {
      setActionResult({ label: `run schedule ${schedule.project}`, status: 'error', error: err.message });
    }
  };

  const deleteSchedule = async (schedule) => {
    try {
      setActionResult({ label: `delete schedule ${schedule.project}`, status: 'running' });
      await schedulesApi.delete(schedule.id);
      setActionResult({ label: `delete schedule ${schedule.project}`, status: 'done' });
      fetchData();
    } catch (err) {
      setActionResult({ label: `delete schedule ${schedule.project}`, status: 'error', error: err.message });
    }
  };

  const loginRegistry = async (event) => {
    event.preventDefault();
    try {
      setActionResult({ label: `registry login ${registryForm.registry || 'Docker Hub'}`, status: 'running' });
      const res = await registries.login(registryForm);
      setActionResult({ label: 'registry login', status: 'done', result: res.data });
      setRegistryForm({ registry: registryForm.registry, username: registryForm.username, password: '' });
    } catch (err) {
      setActionResult({ label: 'registry login', status: 'error', error: err.message });
    }
  };

  const saveAgent = async (event) => {
    event.preventDefault();
    try {
      setActionResult({ label: `save agent ${agentForm.name}`, status: 'running' });
      const res = await agentsApi.save(agentForm);
      setActionResult({ label: `save agent ${agentForm.name}`, status: 'done', result: res.data });
      setAgentForm({ name: '', base_url: '', token: '', enabled: true });
      fetchData();
    } catch (err) {
      setActionResult({ label: `save agent ${agentForm.name}`, status: 'error', error: err.message });
    }
  };

  const deleteAgent = async (agent) => {
    if (!window.confirm(`Delete agent ${agent.name}? Schedules for this agent will also be removed.`)) return;
    try {
      setActionResult({ label: `delete agent ${agent.name}`, status: 'running' });
      await agentsApi.delete(agent.id);
      setActionResult({ label: `delete agent ${agent.name}`, status: 'done' });
      fetchData();
    } catch (err) {
      setActionResult({ label: `delete agent ${agent.name}`, status: 'error', error: err.message });
    }
  };

  const runPrune = async (overrideMode) => {
    // Picking a mode from the dropdown runs it directly (overrideMode); the main
    // split button re-runs the last-selected mode. Every prune mode removes
    // something unrecoverable, and volume-touching modes delete named volumes of
    // any currently-stopped project, so confirm all of them with a specific note.
    const modeKey = overrideMode || pruneMode;
    if (overrideMode) setPruneMode(overrideMode);
    const mode = PRUNE_MODES.find(m => m.key === modeKey);
    const touchesVolumes = ['safe', 'system-all', 'volumes'].includes(modeKey);
    const hostLabel = commandAgent ? commandAgent.name : 'this host';
    const msg = `Run "${mode?.label || modeKey}" on ${hostLabel}?\n\n`
      + (touchesVolumes
        ? 'This removes unused Docker volumes — any project that is currently stopped will lose its named-volume data. This cannot be undone.'
        : 'This permanently removes the selected unused Docker resources and cannot be undone.');
    setShowPruneMenu(false);
    if (!window.confirm(msg)) return;
    setActionResult({ label: `prune: ${mode?.label || modeKey}${cmdTargetLabel}`, status: 'running' });
    try {
      const res = await cmdSystem.prune(modeKey);
      setActionResult({ label: `prune: ${mode?.label || modeKey}${cmdTargetLabel}`, status: 'done', result: res.data });
    } catch (err) {
      setActionResult({ label: `prune: ${mode?.label || modeKey}${cmdTargetLabel}`, status: 'error', error: err.message });
    }
  };

  const toggleBackupProject = (name) => {
    setSelectedBackupProjects(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]);
  };

  const toggleBackupDestination = (id) => {
    setSelectedBackupDestinations(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  };

  const runBackupProject = async (project) => {
    const name = project.name;
    const scoped = backupAPIForSource(project.source_host || (serverSource === 'all' ? '' : serverSource));
    if (!scoped) {
      setActionResult({ label: `backup ${name}`, status: 'error', error: 'Backups are available on this controller and peer controllers only.' });
      return;
    }
    try {
      setActionResult({ label: `backup ${name} on ${scoped.label}`, status: 'running' });
      const body = selectedBackupDestinations.length > 0 ? { destination_ids: selectedBackupDestinations } : {};
      const res = await scoped.api.create(name, body);
      setActionResult({ label: `backup ${name} on ${scoped.label}`, status: 'done', result: res.data });
      fetchData();
    } catch (err) {
      setActionResult({ label: `backup ${name} on ${scoped.label}`, status: 'error', error: err.message });
    }
  };

  const runBackupBatch = async (mode) => {
    if (serverSource === 'all') {
      setActionResult({ label: 'backup batch', status: 'error', error: 'Select one server before starting backups. All servers is a read-only aggregate view for backup data.' });
      return;
    }
    const targets = mode === 'all'
      ? projectList.filter(p => !p.inactive)
      : projectList.filter(project => selectedBackupProjects.includes(project.name));
    if (targets.length === 0) {
      setActionResult({ label: 'backup batch', status: 'error', error: 'No projects selected.' });
      return;
    }
    const scoped = backupAPIForSource(serverSource);
    if (!scoped) {
      setActionResult({ label: 'backup batch', status: 'error', error: 'Backups are available on this controller and peer controllers only.' });
      return;
    }
    const results = [];
    setActionResult({ label: `backup ${targets.length} project${targets.length === 1 ? '' : 's'}`, status: 'running' });
    for (const project of targets) {
      const name = project.name;
      try {
        const body = selectedBackupDestinations.length > 0 ? { destination_ids: selectedBackupDestinations } : {};
        const res = await scoped.api.create(name, body);
        results.push({ project: name, success: true, backup: res.data?.id });
        setActionResult({ label: `backup ${targets.length} projects`, status: 'running', result: { output: results.map(r => `${r.project}: ${r.success ? r.backup : r.error}`).join('\n') } });
      } catch (err) {
        results.push({ project: name, success: false, error: err.message });
      }
    }
    const failed = results.filter(r => !r.success);
    setActionResult({
      label: `backup ${targets.length} projects`,
      status: failed.length ? 'error' : 'done',
      result: { output: results.map(r => `${r.project}: ${r.success ? r.backup : r.error}`).join('\n') },
      error: failed.length ? `${failed.length} project backup${failed.length === 1 ? '' : 's'} failed.` : undefined,
    });
    setSelectedBackupProjects([]);
    fetchData();
  };

  const toggleBackupScheduleProject = (name) => {
    setBackupScheduleForm(current => ({
      ...current,
      projects: current.projects.includes(name) ? current.projects.filter(item => item !== name) : [...current.projects, name],
      all_projects: false,
    }));
  };

  const toggleBackupScheduleDestination = (id) => {
    setBackupScheduleForm(current => ({
      ...current,
      destination_ids: current.destination_ids.includes(id) ? current.destination_ids.filter(item => item !== id) : [...current.destination_ids, id],
    }));
  };

  const saveBackupSchedule = async (event) => {
    event.preventDefault();
    const source = backupScheduleForm.source_host || serverSource;
    const scoped = backupAPIForSource(source);
    if (!scoped || source === 'all') {
      setActionResult({ label: 'save backup schedule', status: 'error', error: 'Select this server or one peer controller before saving a backup schedule.' });
      return;
    }
    const body = {
      id: Number(backupScheduleForm.id) || undefined,
      name: backupScheduleForm.name,
      enabled: backupScheduleForm.enabled,
      projects: backupScheduleForm.all_projects ? [] : backupScheduleForm.projects,
      destination_ids: backupScheduleForm.destination_ids,
      interval_minutes: Number(backupScheduleForm.interval_minutes),
      cadence: backupScheduleForm.cadence,
      time_of_day: backupScheduleForm.time_of_day,
      day_of_week: Number(backupScheduleForm.day_of_week),
      day_of_month: Number(backupScheduleForm.day_of_month),
    };
    try {
      setActionResult({ label: 'save backup schedule', status: 'running' });
      const res = await scoped.api.saveSchedule(body);
      setActionResult({ label: `save backup schedule on ${scoped.label}`, status: 'done', result: res.data });
      setBackupScheduleForm({ id: 0, name: '', projects: [], all_projects: true, destination_ids: [], enabled: true, interval_minutes: 1440, cadence: 'daily', time_of_day: '03:00', day_of_week: 6, day_of_month: 1 });
      fetchData();
    } catch (err) {
      setActionResult({ label: 'save backup schedule', status: 'error', error: err.message });
    }
  };

  const editBackupSchedule = (schedule) => {
    if (serverSource === 'all' && schedule.source_host) {
      setServerSource(schedule.source_host);
      try { localStorage.setItem('cm_server_source', schedule.source_host); } catch {}
    }
    setBackupScheduleForm({
      id: schedule.id,
      name: schedule.name,
      projects: schedule.projects || [],
      all_projects: !schedule.projects || schedule.projects.length === 0,
      destination_ids: schedule.destination_ids || [],
      enabled: Boolean(schedule.enabled),
      interval_minutes: schedule.interval_minutes || 1440,
      cadence: schedule.cadence || 'interval',
      time_of_day: schedule.time_of_day || '03:00',
      day_of_week: schedule.day_of_week ?? 6,
      day_of_month: schedule.day_of_month ?? 1,
      source_host: schedule.source_host || serverSource,
    });
  };

  const runBackupSchedule = async (schedule) => {
    const scoped = backupAPIForSource(schedule.source_host || serverSource);
    if (!scoped) {
      setActionResult({ label: `run backup schedule ${schedule.name}`, status: 'error', error: 'The owning server does not expose controller backup APIs.' });
      return;
    }
    try {
      setActionResult({ label: `run backup schedule ${schedule.name} on ${scoped.label}`, status: 'running' });
      const res = await scoped.api.runSchedule(schedule.id);
      setActionResult({ label: `run backup schedule ${schedule.name} on ${scoped.label}`, status: 'done', result: res.data });
      fetchData();
    } catch (err) {
      setActionResult({ label: `run backup schedule ${schedule.name}`, status: 'error', error: err.message });
    }
  };

  const deleteBackupSchedule = async (schedule) => {
    if (!window.confirm(`Delete backup schedule ${schedule.name}?`)) return;
    const scoped = backupAPIForSource(schedule.source_host || serverSource);
    if (!scoped) {
      setActionResult({ label: `delete backup schedule ${schedule.name}`, status: 'error', error: 'The owning server does not expose controller backup APIs.' });
      return;
    }
    try {
      setActionResult({ label: `delete backup schedule ${schedule.name} on ${scoped.label}`, status: 'running' });
      await scoped.api.deleteSchedule(schedule.id);
      setActionResult({ label: `delete backup schedule ${schedule.name} on ${scoped.label}`, status: 'done' });
      fetchData();
    } catch (err) {
      setActionResult({ label: `delete backup schedule ${schedule.name}`, status: 'error', error: err.message });
    }
  };

  const toggleSelected = (project) => {
    const key = projectSelectionKey(project);
    setSelected((current) => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  };

  const toggleAll = () => {
    const visibleKeys = filteredProjects.map(projectSelectionKey);
    if (visibleKeys.length > 0 && visibleKeys.every(key => selected.includes(key))) {
      setSelected([]);
    } else {
      setSelected(visibleKeys);
    }
  };

  if (loading) return <div className="text-center py-12 text-gray-500">Loading projects...</div>;
  if (error) return <div className="text-center py-12 text-red-700">Error: {error}</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-950">Stack Manager</h1>
          <div className="mt-2">
            <ServerSelector
              value={serverSource}
              onChange={(v) => { setServerSource(v); try { localStorage.setItem('cm_server_source', v); } catch {} }}
              agents={agentList}
              projects={projectList}
              selfName={serverName}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button disabled={refreshing} title="Force a live re-discovery of every project (compose ps, image sources, running state) and clear the server-side cache. Use when container state changed on the host outside the UI (e.g. compose up/down/restart from a shell)." onClick={forceRefresh} className="btn-secondary inline-flex items-center gap-2">
            {refreshing && <span className="spinner" aria-hidden="true"></span>}
            Refresh
          </button>
          <button title="Create a new project directory with a compose.yml file." onClick={() => setShowCreate(!showCreate)} className="btn-primary">Create Project</button>
          <div className="relative inline-flex" ref={pruneMenuRef}>
            <button title={`Run ${PRUNE_MODES.find(mode => mode.key === pruneMode)?.label || 'selected prune command'} on this host.`} onClick={() => runPrune()} className="rounded-l-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-600">
              Prune
            </button>
            <button type="button" title="Choose a Docker prune command." onClick={() => setShowPruneMenu(!showPruneMenu)} className="rounded-r-md border-l border-red-500 bg-red-700 px-2 py-2 text-sm font-medium text-white hover:bg-red-600" aria-haspopup="menu" aria-expanded={showPruneMenu}>
              ▾
            </button>
            {showPruneMenu && (
              <div className="absolute right-0 top-full z-20 mt-1 w-64 overflow-hidden rounded-md border border-gray-200 bg-white py-1 text-sm shadow-lg" role="menu">
                {PRUNE_MODES.map(mode => (
                  <button
                    key={mode.key}
                    type="button"
                    title={mode.title}
                    onClick={() => runPrune(mode.key)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-gray-100 ${pruneMode === mode.key ? 'bg-gray-100 text-blue-700' : 'text-gray-800'}`}
                    role="menuitem"
                  >
                    <span className="w-4">{pruneMode === mode.key ? '✓' : ''}</span>
                    <span>{mode.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="section-panel">
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setMainTab('projects')} className={mainTab === 'projects' ? 'btn-primary' : 'btn-secondary'} title="Show project discovery, filters, and compose actions.">Projects</button>
          <button type="button" onClick={() => setMainTab('backups')} className={mainTab === 'backups' ? 'btn-primary' : 'btn-secondary'} title="Run and schedule backups across projects.">Backups</button>
          <button type="button" onClick={() => setMainTab('system')} className={mainTab === 'system' ? 'btn-primary' : 'btn-secondary'} title="Show system health, enabled modules, and historical host statistics.">System Status</button>
        </div>
      </div>

      {actionResult && <ActionResult result={actionResult} onDismiss={() => setActionResult(null)} />}

      {mainTab === 'projects' && (
        <>
      <UpdatesPanel
        projects={projectList}
        availableProjects={availableUpdateProjects}
        page={updatePageSafe}
        pageCount={updatePageCount}
        pageSize={updatePageSize}
        pagedProjects={pagedUpdateProjects}
        setPage={setUpdatePage}
        setPageSize={(value) => {
          setUpdatePageSize(value);
          setUpdatePage(1);
        }}
        runAction={runAction}
        isPending={isPending}
        runListedUpdates={runListedUpdates}
        checkUpdates={checkUpdates}
        checkingUpdates={checkingUpdates}
        updatingAll={isPending('bulk:update-listed')}
        dismissUpdateNotice={dismissUpdateNotice}
        aggregateView={serverSource === 'all'}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-7">
        <StatCard label="Projects" value={projectList.length} active={quickFilter === 'all'} title="Show all discovered projects." onClick={() => setSummaryFilter('all')} />
        <StatCard label="Running" value={running} active={quickFilter === 'running'} title="Show projects with running containers." onClick={() => setSummaryFilter('running')} />
        <StatCard label="Inactive" value={inactive} active={quickFilter === 'inactive'} title="Show projects marked inactive." onClick={() => setSummaryFilter('inactive')} />
        <StatCard label="Updates available" value={availableUpdateProjects.length} active={quickFilter === 'updates_available'} title="Show projects with image updates from the last check." onClick={() => setSummaryFilter('updates_available')} />
        <StatCard label="No updates" value={noUpdates} active={quickFilter === 'no_updates'} title="Show projects whose update policy skips updates." onClick={() => setSummaryFilter('no_updates')} />
        <StatCard label="Registry services" value={registryServices} active={quickFilter === 'registry'} title="Show projects with registry-backed services." onClick={() => setSummaryFilter('registry')} />
        <StatCard label="Custom builds" value={customServices} active={quickFilter === 'custom'} title="Show projects with custom build services." onClick={() => setSummaryFilter('custom')} />
      </div>

      {showCreate && (
        <form onSubmit={createProject} className="section-panel space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-gray-950">Create Project</h2>
            <button type="button" title="Close project creation." onClick={() => setShowCreate(false)} className="btn-secondary">Close</button>
          </div>
          <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
            <div className="space-y-3">
              <Field label="Project name" title="Folder name under the configured root. Use letters, numbers, dots, underscores, or hyphens.">
                <input required value={createForm.name} onChange={e => setCreateForm({ ...createForm, name: e.target.value })} className="input" placeholder="example-stack" />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Run UID" title="Container user UID written to STACK_UID/PUID/UID/USER_UID. Leave blank to use the Stack Manager server user.">
                  <input value={createForm.run_as_uid} onChange={e => setCreateForm({ ...createForm, run_as_uid: e.target.value })} className="input" placeholder="auto" inputMode="numeric" />
                </Field>
                <Field label="Run GID" title="Container group GID written to STACK_GID/PGID/GID/USER_GID. Leave blank to use the Stack Manager server group.">
                  <input value={createForm.run_as_gid} onChange={e => setCreateForm({ ...createForm, run_as_gid: e.target.value })} className="input" placeholder="auto" inputMode="numeric" />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Generate compose.override.yml so every service runs as the UID/GID above. Leave off unless the stack uses bind mounts that need to match a specific host user — it breaks images that require their own internal UID (MariaDB, MySQL, Postgres, WordPress first-boot, most linuxserver.io images).">
                <input type="checkbox" checked={createForm.enforce_user} onChange={e => setCreateForm({ ...createForm, enforce_user: e.target.checked })} />
                Force run-as user on every service (advanced — breaks databases)
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Create the project but exclude it from normal operations until activated.">
                <input type="checkbox" checked={createForm.inactive} onChange={e => setCreateForm({ ...createForm, inactive: e.target.checked })} />
                Start inactive
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Allow replacing compose.yml and .env if the folder already exists.">
                <input type="checkbox" checked={createForm.overwrite} onChange={e => setCreateForm({ ...createForm, overwrite: e.target.checked })} />
                Overwrite existing
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Inject deploy.resources.reservations.devices so the stack's first service can use an NVIDIA GPU before you spin it up. Requires the host GPU stack (Settings > GPU). You can also add it later from a project's Overview.">
                <input type="checkbox" checked={composeHasGpu(createForm.compose_content)} onChange={e => setCreateForm({ ...createForm, compose_content: applyGpuToCompose(createForm.compose_content, e.target.checked) })} />
                Add GPU passthrough (NVIDIA)
              </label>
              <button type="submit" title="Create the compose project folder and files." className="btn-primary w-full">Create</button>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Field label="compose.yml" title="Full Docker Compose YAML that will be written to compose.yml.">
                <textarea required value={createForm.compose_content} onChange={e => setCreateForm({ ...createForm, compose_content: e.target.value })} className="textarea h-64 font-mono" />
              </Field>
              <Field label=".env" title="Optional environment file written with owner-readable permissions.">
                <textarea value={createForm.env_content} onChange={e => setCreateForm({ ...createForm, env_content: e.target.value })} className="textarea h-64 font-mono" placeholder="KEY=value" />
              </Field>
            </div>
          </div>
        </form>
      )}

      <div className="section-panel">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div className="grid gap-3 sm:grid-cols-3 xl:w-[620px]">
            <Field label="Search" title="Filter projects by name or directory.">
              <input value={filters.query} onChange={e => setFilters({ ...filters, query: e.target.value })} className="input" placeholder="project or path" />
            </Field>
            <Field label="Single action timeout (0 = none)" title="Optional seconds for individual pull/update jobs. Zero has no deadline. Bulk actions still use a 300 second minimum because they use a synchronous API.">
              <input type="number" min="0" value={timeout} onChange={e => setTimeoutValue(Number(e.target.value))} className="input" />
            </Field>
            <div className="flex items-end gap-4 pb-2">
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Show projects marked with .inactive.">
                <input type="checkbox" checked={filters.includeInactive} onChange={e => setFilters({ ...filters, includeInactive: e.target.checked })} />
                Inactive
              </label>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Show only projects with running containers.">
                <input type="checkbox" checked={filters.runningOnly} onChange={e => setFilters({ ...filters, runningOnly: e.target.checked })} />
                Running
              </label>
              {quickFilter !== 'all' && (
                <button title="Clear the summary-card filter." onClick={() => setSummaryFilter('all')} className="mini-button" type="button">
                  Clear {quickFilter.replace('_', ' ')}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {ACTIONS.map(action => {
              const actionProjects = selected.length > 0 ? projectList.filter(p => selected.includes(projectSelectionKey(p))) : filteredProjects;
              const runnableCount = actionProjects.filter(project => canRunProjectAction(project, action.key)).length;
              return (
              <ProjectActionButton key={action.key} projects={actionProjects} action={action.key} disabled={serverSource === 'all' || isPending(`bulk:${action.key}`)} disabledReason={serverSource === 'all' ? 'Select one server before changing projects. All Servers is read-only.' : ''} title={`${action.title} Applies to selected rows, or the current filtered list if none are selected.`} onClick={() => runBulk(action.key)} className={`${action.key === 'down' ? 'btn-danger' : 'btn-secondary'} ${(serverSource === 'all' || runnableCount === 0) ? 'opacity-50' : ''} inline-flex items-center gap-2`}>
                {isPending(`bulk:${action.key}`) && <span className="spinner" aria-hidden="true"></span>}
                {action.label} {runnableCount}
              </ProjectActionButton>
            )})}
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                <th className="w-10 py-2"><input title="Select or clear all visible projects." type="checkbox" checked={filteredProjects.length > 0 && filteredProjects.every(p => selected.includes(projectSelectionKey(p)))} onChange={toggleAll} /></th>
                <th className="py-2">Project</th>
                <th className="py-2">State</th>
                <th className="py-2">Sources</th>
                <th className="py-2 pr-4">Containers</th>
                <th className="py-2">Directory</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredProjects.map(p => (
                <tr key={projectSelectionKey(p)} className="border-b border-gray-100 align-top">
                  <td className="py-3"><input title={`Select ${p.name} for bulk actions.`} type="checkbox" checked={selected.includes(projectSelectionKey(p))} onChange={() => toggleSelected(p)} /></td>
                  <td className="py-3">
                    <ProjectLinks project={p} />
                    <div className="mt-1 flex gap-1">
                      {p.source_host && p.source_host !== 'local' && <Badge tone="blue">{p.source_host}</Badge>}
                      {p.inactive && <Badge tone="amber">inactive</Badge>}
                      {p.has_hook?.update && <Badge tone="cyan">update hook</Badge>}
                      {p.update_policy?.effective_policy === 'no_updates' && <Badge tone="amber">no updates</Badge>}
                      {p.update_status?.error ? (
                        <Link
                          to={`${projectDetailHref(p, 'overview')}#update-check-warning`}
                          className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                          title={`View update-check warning: ${p.update_status.error}`}
                        >
                          <Badge tone={updateStatusTone(p)}>{updateStatusLabel(p)}</Badge>
                          View warning
                        </Link>
                      ) : p.update_status?.available ? (
                        <Link to={projectDetailHref(p, 'sources')} title={`${p.update_status?.count || 1} image updates available`}>
                          <Badge tone={updateStatusTone(p)}>{updateStatusLabel(p)}</Badge>
                        </Link>
                      ) : (
                        <Badge tone={updateStatusTone(p)}>{updateStatusLabel(p)}</Badge>
                      )}
                      {p.template_update_available && (
                        <Link to={`/projects/${encodeURIComponent(p.name)}`} title="A newer catalog template is available — open the stack to review and apply the compose + .env update.">
                          <Badge tone="blue">template update</Badge>
                        </Link>
                      )}
                    </div>
                  </td>
                  <td className="py-3"><Badge tone={projectStateTone(p)}>{projectState(p)}</Badge></td>
                  <td className="py-3">
                    <SourceSummary sources={p.image_sources || []} error={p.sources_error} />
                  </td>
                  <td className="py-3 pr-4 text-gray-700">{p.containers?.length || 0}</td>
                  <td className="py-3 max-w-[300px] truncate font-mono text-xs text-gray-500" title={p.dir}>{p.dir}</td>
                  <td className="py-3">
                    <div className="flex justify-end gap-1">
                      {ACTIONS.map(action => {
                        const blockedReason = projectActionBlockedReason(p, action.key);
                        const imageActionBlocked = serverSource === 'all' || !!blockedReason;
                        return (
                        <ProjectActionButton key={action.key} project={p} action={action.key} disabled={isPending(`${p.source_host || 'local'}:${p.name}:${action.key}`) || serverSource === 'all'} disabledReason={serverSource === 'all' ? 'Select one server before changing projects. All Servers is read-only.' : ''} title={action.title} onClick={() => runAction(p, action.key)} className={`${action.key === 'down' ? 'mini-danger' : 'mini-button'} ${imageActionBlocked ? 'opacity-50' : ''} inline-flex items-center gap-1`}>
                          {isPending(`${p.source_host || 'local'}:${p.name}:${action.key}`) && <span className="spinner" aria-hidden="true"></span>}
                          {action.label}
                        </ProjectActionButton>
                      )})}
                      <button disabled={!p.inactive} title={p.inactive ? 'Delete the whole project directory after exact-name confirmation.' : 'Mark the project inactive before deleting its directory.'} onClick={() => deleteProject(p)} className={p.inactive ? 'mini-danger' : 'mini-button opacity-50'}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredProjects.length === 0 && <div className="py-8 text-center text-gray-500">No projects match the current filters.</div>}
        </div>
      </div>

        </>
      )}


      {mainTab === 'backups' && (
        <BackupsPanel
          projects={projectList}
          backups={backupList}
          destinations={backupDestinations}
          schedules={backupSchedules}
          serverSource={serverSource}
          scopeWarning={backupScopeWarning}
          selectedProjects={selectedBackupProjects}
          selectedDestinations={selectedBackupDestinations}
          scheduleForm={backupScheduleForm}
          setScheduleForm={setBackupScheduleForm}
          toggleProject={toggleBackupProject}
          toggleDestination={toggleBackupDestination}
          runProject={runBackupProject}
          runBatch={runBackupBatch}
          toggleScheduleProject={toggleBackupScheduleProject}
          toggleScheduleDestination={toggleBackupScheduleDestination}
          saveSchedule={saveBackupSchedule}
          editSchedule={editBackupSchedule}
          runSchedule={runBackupSchedule}
          deleteSchedule={deleteBackupSchedule}
        />
      )}

      {mainTab === 'system' && (
        <SystemStatus
          skills={skillList}
          summary={metricsSummary}
          history={metricsHistory}
          onRefresh={async () => {
            setActionResult({ label: 'metrics refresh', status: 'running' });
            try {
              const res = await metricsApi.refresh();
              const [skillsRes, hist] = await Promise.all([skillsApi.list(), metricsApi.history(24)]);
              setSkillList(skillsRes.data || []);
              setMetricsSummary(res.data || null);
              setMetricsHistory(hist.data || []);
              setActionResult({ label: 'metrics refresh', status: 'done' });
            } catch (err) {
              setActionResult({ label: 'metrics refresh', status: 'error', error: err.message });
            }
          }}
        />
      )}
    </div>
  );
}

function SystemStatus({ skills, summary, history, onRefresh }) {
  return (
    <div className="space-y-4">
      <div className="section-panel">
        <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-950">System Status</h2>
            <p className="text-sm text-gray-600">Host modules, cache health, and historical system statistics.</p>
          </div>
          <Badge tone="blue">{skills.length} modules</Badge>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {skills.map(s => (
            <div key={s.name} className="rounded-md border border-gray-200 p-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-medium capitalize text-gray-900">{s.name === 'frontend' ? 'web dashboard' : s.name}</div>
                  <div className="mt-1 text-xs text-gray-500">{s.description}</div>
                  {s.version && <div className="mt-2 text-xs text-gray-400">v{s.version}</div>}
                </div>
                <Badge tone={s.healthy ? 'green' : 'red'}>{s.healthy ? 'healthy' : 'down'}</Badge>
              </div>
            </div>
          ))}
          {skills.length === 0 && <div className="py-6 text-sm text-gray-500">No system modules reported yet.</div>}
        </div>
      </div>
      <MetricsPanel summary={summary} history={history} onRefresh={onRefresh} />
    </div>
  );
}

function UpdatesPanel({ projects, availableProjects, pagedProjects, page, pageCount, pageSize, setPage, setPageSize, runAction, isPending, runListedUpdates, checkUpdates, checkingUpdates, updatingAll, dismissUpdateNotice, aggregateView }) {
  const eligibleProjects = projects.filter(project => !project.controller);
  const checkedCount = eligibleProjects.filter(project => project.update_status?.checked).length;
  const lastChecked = eligibleProjects
    .map(project => project.update_status?.checked_at)
    .filter(Boolean)
    .sort()
    .pop();
  return (
    <div className="section-panel">
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-950">Updates</h2>
          <p className="text-sm text-gray-600">{availableProjects.length} project{availableProjects.length === 1 ? '' : 's'} with available image updates. Last check: {lastChecked ? formatDate(lastChecked) : 'never'}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-500">{checkedCount}/{eligibleProjects.length} checked</span>
          <button type="button" className="btn-secondary inline-flex items-center gap-2" disabled={checkingUpdates || updatingAll} onClick={checkUpdates} title="Check every active project for newer images. Nothing is pulled or restarted. Schedules are optional.">
            {checkingUpdates && <span className="spinner" aria-hidden="true"></span>}
            {checkingUpdates ? 'Checking…' : 'Check for Updates'}
          </button>
          <button type="button" className="btn-primary inline-flex items-center gap-2" disabled={aggregateView || availableProjects.length === 0 || updatingAll} onClick={runListedUpdates} title={aggregateView ? 'Select one server before updating projects. All Servers is read-only.' : `Update all ${availableProjects.length} listed project${availableProjects.length === 1 ? '' : 's'}, one project at a time.`}>
            {updatingAll && <span className="spinner" aria-hidden="true"></span>}
            {updatingAll ? 'Updating All…' : `Update All (${availableProjects.length})`}
          </button>
          <select className="input max-w-[120px]" value={pageSize} onChange={e => setPageSize(Number(e.target.value))} title="Rows per page.">
            {[10, 25, 50, 100].map(size => <option key={size} value={size}>{size} rows</option>)}
          </select>
          <button type="button" className="mini-button" disabled={page <= 1} onClick={() => setPage(page - 1)} title="Previous page.">Prev</button>
          <span className="text-xs text-gray-500">Page {page} of {pageCount}</span>
          <button type="button" className="mini-button" disabled={page >= pageCount} onClick={() => setPage(page + 1)} title="Next page.">Next</button>
        </div>
      </div>
      {pagedProjects.length === 0 ? (
        <div className="text-sm text-gray-500">{checkedCount === 0 ? 'No project has been checked yet. Click Check for Updates.' : 'Everything checked is up to date.'}</div>
      ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[920px] text-left text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
              <th className="py-2">Project</th>
              <th>Status</th>
              <th>Available Images</th>
              <th>Last Check</th>
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {pagedProjects.map(project => {
              const checks = (project.update_status?.images || []).filter(check => check.update_available);
              return (
                <tr key={projectSelectionKey(project)} className="border-b border-gray-100 align-top">
                  <td className="py-3">
                    <ProjectLinks project={project} />
                    <div className="mt-1 flex flex-wrap gap-1">
                      {project.inactive && <Badge tone="amber">inactive</Badge>}
                      {project.controller && <Badge tone="blue">Stack Manager</Badge>}
                      <Badge tone={projectStateTone(project)}>{projectState(project)}</Badge>
                    </div>
                  </td>
                  <td className="py-3"><Badge tone={updateStatusTone(project)}>{updateStatusLabel(project)}</Badge></td>
                  <td className="max-w-[360px] py-3 text-xs text-gray-600">
                    {checks.length > 0 ? checks.map(check => (
                      <div key={`${check.service}:${check.image}`} className="mb-2">
                        <div className="font-medium text-gray-800">{check.service}</div>
                        <div className="break-all font-mono text-gray-500">{check.image}</div>
                      </div>
                    )) : 'No checked image updates available.'}
                  </td>
                  <td className="py-3 text-xs text-gray-600">
                    <div>{project.update_status?.checked_at ? `Checked ${formatDate(project.update_status.checked_at)}` : 'Never checked'}</div>
                    {project.update_status?.error && <div className="mt-1 text-amber-700">{project.update_status.error}</div>}
                  </td>
                  <td className="py-3">
                    <div className="flex justify-end gap-1">
                      <ProjectActionButton type="button" project={project} action="pull" disabled={aggregateView || updatingAll || isPending(`${project.source_host || 'local'}:${project.name}:pull`)} disabledReason={aggregateView ? 'Select one server before changing projects. All Servers is read-only.' : ''} onClick={() => runAction(project, 'pull')} className="mini-button inline-flex items-center gap-1" title="Pull images for this project without restarting containers.">
                        {isPending(`${project.source_host || 'local'}:${project.name}:pull`) && <span className="spinner" aria-hidden="true"></span>}
                        {isPending(`${project.source_host || 'local'}:${project.name}:pull`) ? 'Pulling…' : 'Pull'}
                      </ProjectActionButton>
                      <ProjectActionButton type="button" project={project} action="update" disabled={aggregateView || updatingAll || isPending(`${project.source_host || 'local'}:${project.name}:update`)} disabledReason={aggregateView ? 'Select one server before changing projects. All Servers is read-only.' : ''} onClick={() => runAction(project, 'update')} className="mini-button inline-flex items-center gap-1" title="Pull images and recreate only this project using its existing configuration.">
                        {isPending(`${project.source_host || 'local'}:${project.name}:update`) && <span className="spinner" aria-hidden="true"></span>}
                        {isPending(`${project.source_host || 'local'}:${project.name}:update`) ? 'Updating…' : 'Update This'}
                      </ProjectActionButton>
                      <button type="button" disabled={updatingAll} onClick={() => dismissUpdateNotice(project)} className="mini-button" title="Hide this notice until the next update check.">Dismiss</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}

function BackupsPanel({
  projects,
  backups,
  destinations,
  schedules,
  serverSource,
  scopeWarning,
  selectedProjects,
  selectedDestinations,
  scheduleForm,
  setScheduleForm,
  toggleProject,
  toggleDestination,
  runProject,
  runBatch,
  toggleScheduleProject,
  toggleScheduleDestination,
  saveSchedule,
  editSchedule,
  runSchedule,
  deleteSchedule,
}) {
  const activeProjects = projects.filter(project => !project.inactive);
  const enabledDestinations = destinations.filter(destination => destination.enabled);
  const totalBytes = backups.reduce((sum, backup) => sum + Number(backup.size_bytes || 0), 0);
  return (
    <div className="space-y-4">
      {scopeWarning && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Some backup data is unavailable: {scopeWarning}
        </div>
      )}
      {serverSource === 'all' && (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
          All servers combines backup records and scheduled backups from this controller and registered peer controllers. Select one server above to create backups or edit a schedule.
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-4">
        <MetricCard label="Backup archives" value={backups.length} sub={formatBytes(totalBytes)} />
        <MetricCard label="Backup endpoints" value={enabledDestinations.length} sub={`${destinations.length} configured`} />
        <MetricCard label="Backup schedules" value={schedules.length} sub={`${schedules.filter(s => s.enabled).length} enabled`} />
        <MetricCard label="Active projects" value={activeProjects.length} />
      </div>

      <div className="section-panel">
        <div className="mb-4 flex flex-col gap-2 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-950">Run Backups</h2>
            <p className="text-sm text-gray-600">Create local archives and optionally copy them to configured endpoints.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={serverSource === 'all'} className="btn-secondary" onClick={() => runBatch('selected')} title={serverSource === 'all' ? 'Select one server before starting backups.' : 'Back up checked projects.'}>Backup Selected ({selectedProjects.length})</button>
            <button type="button" disabled={serverSource === 'all'} className="btn-primary" onClick={() => runBatch('all')} title={serverSource === 'all' ? 'Select one server before starting backups.' : 'Back up every active project.'}>Backup All Active</button>
          </div>
        </div>

        <div className="mb-4 rounded-md border border-gray-200 p-3">
          <div className="mb-2 text-sm font-medium text-gray-800">Copy to endpoints</div>
          <div className="flex flex-wrap gap-3">
            {enabledDestinations.map(destination => (
              <label key={`${destination.source_host || 'local'}:${destination.id}`} className="flex items-center gap-2 text-sm text-gray-700" title={`Copy new backups to ${destination.name}.`}>
                <input type="checkbox" disabled={serverSource === 'all'} checked={selectedDestinations.includes(destination.id)} onChange={() => toggleDestination(destination.id)} />
                {destination.name} <span className="text-xs text-gray-500">({destination.type}{serverSource === 'all' ? ` · ${destination.source_host === 'local' ? 'This server' : destination.source_host}` : ''})</span>
              </label>
            ))}
            {enabledDestinations.length === 0 && <span className="text-sm text-gray-500">No enabled endpoints. Configure them in Settings &gt; Backup Endpoints.</span>}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                <th className="w-10 py-2">Pick</th>
                <th>Project</th>
                <th>State</th>
                <th>Last local backup</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {projects.map(project => {
                const source = project.source_host || (serverSource === 'all' ? 'local' : serverSource);
                const lastBackup = backups.find(backup => backup.project === project.name && (backup.source_host || 'local') === source);
                return (
                  <tr key={`${source}:${project.name}`} className="border-b border-gray-100">
                    <td className="py-3"><input type="checkbox" disabled={serverSource === 'all'} checked={selectedProjects.includes(project.name)} onChange={() => toggleProject(project.name)} title={serverSource === 'all' ? 'Select one server before starting backups.' : `Select ${project.name} for backup.`} /></td>
                    <td className="py-3"><ProjectLinks project={project} />{serverSource === 'all' && <div className="text-xs text-gray-500">{source === 'local' ? 'This server' : source}</div>}</td>
                    <td><Badge tone={project.inactive ? 'amber' : projectStateTone(project)}>{project.inactive ? 'inactive' : projectState(project)}</Badge></td>
                    <td className="text-xs text-gray-500">{lastBackup ? `${formatDate(lastBackup.created_at)} · ${formatBytes(lastBackup.size_bytes)}` : 'none'}</td>
                    <td className="text-right"><button type="button" disabled={serverSource === 'all'} className="mini-button" onClick={() => runProject(project)} title={serverSource === 'all' ? 'Select one server before starting backups.' : `Create a backup for ${project.name}.`}>Backup</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {projects.length === 0 && <div className="py-8 text-center text-sm text-gray-500">No projects discovered.</div>}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
        {serverSource === 'all' ? (
          <div className="section-panel">
            <h2 className="text-lg font-semibold text-gray-950">Backup Schedule Editor</h2>
            <p className="mt-2 text-sm text-gray-600">Select this server or one peer controller above to create or edit its backup schedules.</p>
          </div>
        ) : (
        <form onSubmit={saveSchedule} className="section-panel space-y-3">
          <h2 className="text-lg font-semibold text-gray-950">{scheduleForm.id ? 'Edit Backup Schedule' : 'New Backup Schedule'}</h2>
          <Field label="Name" title="Friendly schedule name.">
            <input className="input" value={scheduleForm.name} onChange={e => setScheduleForm({ ...scheduleForm, name: e.target.value })} placeholder="nightly backups" required />
          </Field>
          <Field label="Cadence" title="Choose a daily, weekly, monthly, or custom interval backup schedule.">
            <select className="input" title="Choose a daily, weekly, monthly, or custom interval backup schedule." value={scheduleForm.cadence} onChange={e => setScheduleForm({ ...scheduleForm, cadence: e.target.value })}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="interval">Every N minutes</option>
            </select>
          </Field>
          {scheduleForm.cadence !== 'interval' && (
            <Field label="Time (server timezone)" title="Time when this backup starts, using the selected server's configured timezone.">
              <input className="input" title="Time when this backup starts in the selected server's timezone." type="time" value={scheduleForm.time_of_day} onChange={e => setScheduleForm({ ...scheduleForm, time_of_day: e.target.value })} required />
            </Field>
          )}
          {scheduleForm.cadence === 'weekly' && (
            <Field label="Day of week" title="Weekday when this backup runs.">
              <select className="input" title="Weekday when this backup runs." value={scheduleForm.day_of_week} onChange={e => setScheduleForm({ ...scheduleForm, day_of_week: Number(e.target.value) })}>
                {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => <option key={day} value={index}>{day}</option>)}
              </select>
            </Field>
          )}
          {scheduleForm.cadence === 'monthly' && (
            <Field label="Day of month" title="Day 1 through 31; shorter months run on their last day.">
              <input className="input" title="Day 1 through 31; shorter months run on their last day." type="number" min="1" max="31" value={scheduleForm.day_of_month} onChange={e => setScheduleForm({ ...scheduleForm, day_of_month: Number(e.target.value) })} required />
            </Field>
          )}
          {scheduleForm.cadence === 'interval' && (
            <Field label="Every minutes" title="Minimum 5 minutes.">
              <input className="input" title="Number of minutes between backups; minimum 5." type="number" min="5" value={scheduleForm.interval_minutes} onChange={e => setScheduleForm({ ...scheduleForm, interval_minutes: Number(e.target.value) })} required />
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm text-gray-700" title="Run this schedule automatically.">
            <input type="checkbox" checked={scheduleForm.enabled} onChange={e => setScheduleForm({ ...scheduleForm, enabled: e.target.checked })} />
            Enabled
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-700" title="Back up every active project when the schedule runs.">
            <input type="checkbox" checked={scheduleForm.all_projects} onChange={e => setScheduleForm({ ...scheduleForm, all_projects: e.target.checked, projects: e.target.checked ? [] : scheduleForm.projects })} />
            All active projects
          </label>
          {!scheduleForm.all_projects && (
            <div className="max-h-40 overflow-auto rounded-md border border-gray-200 p-2">
              {projects.map(project => (
                <label key={project.name} className="flex items-center gap-2 py-1 text-sm text-gray-700">
                  <input type="checkbox" checked={scheduleForm.projects.includes(project.name)} onChange={() => toggleScheduleProject(project.name)} />
                  {project.name}
                </label>
              ))}
            </div>
          )}
          <div className="rounded-md border border-gray-200 p-2">
            <div className="mb-1 text-sm font-medium text-gray-800">Endpoints</div>
            {enabledDestinations.map(destination => (
              <label key={destination.id} className="flex items-center gap-2 py-1 text-sm text-gray-700">
                <input type="checkbox" checked={scheduleForm.destination_ids.includes(destination.id)} onChange={() => toggleScheduleDestination(destination.id)} />
                {destination.name} <span className="text-xs text-gray-500">({destination.type})</span>
              </label>
            ))}
            {enabledDestinations.length === 0 && <div className="text-sm text-gray-500">No enabled endpoints selected; schedules will create local backups only.</div>}
          </div>
          <div className="flex gap-2">
            <button className="btn-primary flex-1" title="Save this backup schedule.">Save Schedule</button>
            {scheduleForm.id > 0 && (
              <button type="button" className="btn-secondary" onClick={() => setScheduleForm({ id: 0, name: '', projects: [], all_projects: true, destination_ids: [], enabled: true, interval_minutes: 1440, cadence: 'daily', time_of_day: '03:00', day_of_week: 6, day_of_month: 1 })} title="Clear the edit form.">New</button>
            )}
          </div>
        </form>
        )}

        <div className="section-panel">
          <h2 className="mb-3 text-lg font-semibold text-gray-950">Backup Schedules</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                  <th className="py-2">Name</th>
                  {serverSource === 'all' && <th>Server</th>}
                  <th>Scope</th>
                  <th>Cadence</th>
                  <th>Next Run</th>
                  <th>Last Run</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map(schedule => (
                  <tr key={`${schedule.source_host || 'local'}:${schedule.id}`} className="border-b border-gray-100 align-top">
                    <td className="py-3 font-medium">{schedule.name}</td>
                    {serverSource === 'all' && <td className="py-3 text-xs text-gray-600">{schedule.source_host === 'local' ? 'This server' : schedule.source_host}</td>}
                    <td className="py-3 text-xs text-gray-600">{schedule.projects?.length ? schedule.projects.join(', ') : 'all active projects'}</td>
                    <td>{formatCadence(schedule)}</td>
                    <td className="text-xs text-gray-500">{formatDate(schedule.next_run_at)}</td>
                    <td className="text-xs text-gray-500">{formatDate(schedule.last_run_at)}</td>
                    <td>
                      <Badge tone={!schedule.enabled ? 'gray' : schedule.last_status === 'failed' ? 'red' : schedule.last_status === 'partial' ? 'amber' : 'green'}>
                        {!schedule.enabled ? 'disabled' : schedule.last_status || 'ready'}
                      </Badge>
                      {schedule.last_error && <div className="mt-1 max-w-[260px] whitespace-pre-wrap text-xs text-red-700">{schedule.last_error}</div>}
                    </td>
                    <td className="py-3">
                      <div className="flex justify-end gap-1">
                        <button type="button" className="mini-button" onClick={() => editSchedule(schedule)} title="Edit this schedule.">Edit</button>
                        <button type="button" className="mini-button" onClick={() => runSchedule(schedule)} title="Run this schedule now.">Run</button>
                        <button type="button" className="mini-danger" onClick={() => deleteSchedule(schedule)} title="Delete this schedule.">Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {schedules.length === 0 && <div className="py-8 text-center text-sm text-gray-500">No backup schedules configured.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function MetricsPanel({ summary, history, onRefresh }) {
  const lastSample = summary?.last_sampled_at ? new Date(summary.last_sampled_at).toLocaleString() : 'No samples yet';
  const hostHistory = aggregateHistory(history);
  return (
    <div className="section-panel">
      <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-950">Operations History</h2>
          <p className="text-sm text-gray-600">Background sampled every 15-30 minutes. Last sample: {lastSample}</p>
        </div>
        <button title="Run project cache warmup and metrics collection now." onClick={onRefresh} className="btn-secondary">Refresh Metrics</button>
      </div>
      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
        <MetricCard label="Containers" value={summary?.container_count || 0} />
        <MetricCard label="CPU avg" value={`${(summary?.cpu_percent_avg || 0).toFixed(1)}%`} />
        <MetricCard label="Memory avg" value={`${(summary?.memory_percent_avg || 0).toFixed(1)}%`} />
        <MetricCard label="Inbound" value={formatBytes(summary?.net_rx_bytes || 0)} />
        <MetricCard label="Outbound" value={formatBytes(summary?.net_tx_bytes || 0)} />
        <MetricCard label="Backups 24h" value={summary?.backup_count_24h || 0} sub={formatBytes(summary?.backup_bytes_24h || 0)} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <LineChart
          title="CPU and memory trend"
          points={hostHistory}
          series={[
            { key: 'cpu_percent_avg', label: 'CPU %', color: '#2563eb' },
            { key: 'memory_percent_avg', label: 'Memory %', color: '#16a34a' },
          ]}
          valueSuffix="%"
        />
        <LineChart
          title="Network traffic counters"
          points={hostHistory}
          series={[
            { key: 'net_rx_bytes', label: 'Inbound', color: '#0891b2' },
            { key: 'net_tx_bytes', label: 'Outbound', color: '#dc2626' },
          ]}
          formatter={formatBytes}
        />
      </div>
      <BackupActivity activity={summary?.backup_activity_24h || []} />
    </div>
  );
}

function aggregateHistory(points) {
  const grouped = new Map();
  for (const point of points || []) {
    const key = point.sampled_at;
    const current = grouped.get(key) || {
      sampled_at: key,
      container_count: 0,
      cpu_weighted: 0,
      memory_weighted: 0,
      memory_usage_bytes: 0,
      net_rx_bytes: 0,
      net_tx_bytes: 0,
    };
    const count = Number(point.container_count || 0);
    current.container_count += count;
    current.cpu_weighted += Number(point.cpu_percent_avg || 0) * count;
    current.memory_weighted += Number(point.memory_percent_avg || 0) * count;
    current.memory_usage_bytes += Number(point.memory_usage_bytes || 0);
    current.net_rx_bytes += Number(point.net_rx_bytes || 0);
    current.net_tx_bytes += Number(point.net_tx_bytes || 0);
    grouped.set(key, current);
  }
  return Array.from(grouped.values()).map(point => ({
    sampled_at: point.sampled_at,
    container_count: point.container_count,
    cpu_percent_avg: point.container_count ? point.cpu_weighted / point.container_count : 0,
    memory_percent_avg: point.container_count ? point.memory_weighted / point.container_count : 0,
    memory_usage_bytes: point.memory_usage_bytes,
    net_rx_bytes: point.net_rx_bytes,
    net_tx_bytes: point.net_tx_bytes,
  }));
}

function MetricCard({ label, value, sub }) {
  return (
    <div className="rounded-md border border-gray-200 p-3">
      <div className="text-lg font-semibold text-gray-950">{value}</div>
      <div className="text-xs text-gray-500">{label}</div>
      {sub && <div className="mt-1 text-xs text-gray-500">{sub}</div>}
    </div>
  );
}

function LineChart({ title, points, series, formatter, valueSuffix = '' }) {
  const width = 720;
  const height = 190;
  const pad = 28;
  const values = points.flatMap(p => series.map(s => Number(p[s.key] || 0)));
  const max = Math.max(1, ...values);
  const x = (i) => points.length <= 1 ? pad : pad + (i * (width - pad * 2)) / (points.length - 1);
  const y = (value) => height - pad - (Number(value || 0) / max) * (height - pad * 2);
  const label = formatter ? formatter(max) : `${max.toFixed(1)}${valueSuffix}`;
  return (
    <div className="rounded-md border border-gray-200 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-gray-950">{title}</h3>
        <div className="flex flex-wrap gap-2 text-xs text-gray-500">
          {series.map(s => <span key={s.key}><span style={{ backgroundColor: s.color }} className="mr-1 inline-block h-2 w-2 rounded-full" />{s.label}</span>)}
        </div>
      </div>
      {points.length === 0 ? (
        <div className="py-12 text-center text-sm text-gray-500">No history collected yet.</div>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title} className="h-52 w-full">
          <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="#94a3b8" strokeWidth="1" />
          <line x1={pad} y1={pad} x2={pad} y2={height - pad} stroke="#94a3b8" strokeWidth="1" />
          <text x={pad + 4} y={pad - 8} fill="#64748b" fontSize="12">{label}</text>
          {series.map(s => (
            <polyline
              key={s.key}
              fill="none"
              stroke={s.color}
              strokeWidth="2.5"
              points={points.map((p, i) => `${x(i)},${y(p[s.key])}`).join(' ')}
            />
          ))}
        </svg>
      )}
    </div>
  );
}

function BackupActivity({ activity }) {
  const max = Math.max(1, ...activity.map(p => (p.backups || 0) + (p.restores || 0) + (p.uploads || 0)));
  return (
    <div className="mt-4 rounded-md border border-gray-200 p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-950">Backup and restore activity</h3>
        <span className="text-xs text-gray-500">24h</span>
      </div>
      {activity.length === 0 ? (
        <div className="py-8 text-center text-sm text-gray-500">No backup activity recorded yet.</div>
      ) : (
        <div className="flex h-28 items-end gap-1">
          {activity.map(point => {
            const total = (point.backups || 0) + (point.restores || 0) + (point.uploads || 0);
            return (
              <div key={point.bucket_start} title={`${new Date(point.bucket_start).toLocaleString()}: ${total} events`} className="flex flex-1 items-end">
                <div className="w-full rounded-t bg-blue-600" style={{ height: `${Math.max(8, (total / max) * 100)}%` }} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SourceSummary({ sources, error }) {
  const registry = sources.filter(s => s.source_type === 'registry').length;
  const custom = sources.filter(s => s.source_type === 'custom').length;
  const unknown = sources.filter(s => s.source_type === 'unknown').length;
  return (
    <div className="flex flex-wrap gap-1">
      {registry > 0 && <Badge tone="blue">{registry} registry</Badge>}
      {custom > 0 && <Badge tone="violet">{custom} custom</Badge>}
      {unknown > 0 && <Badge tone="gray">{unknown} unknown</Badge>}
      {sources.length === 0 && (error
        ? <span title={error}><Badge tone="red">compose error</Badge><span className="mt-1 block max-w-[220px] truncate text-xs text-red-600">{error}</span></span>
        : <span className="text-gray-400">not parsed</span>)}
    </div>
  );
}

function ProjectLinks({ project }) {
  const docCount = project.documentation?.length || 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link to={projectDetailHref(project)} className="font-medium text-blue-700 hover:underline">{project.name}</Link>
      <Link
        to={projectDetailHref(project, 'docs')}
        className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-800 hover:bg-blue-100"
        title="Open project-local documentation."
      >
        Docs{docCount > 0 ? ` ${docCount}` : ''}
      </Link>
    </div>
  );
}

function projectDetailHref(project, tab = '') {
  const params = new URLSearchParams();
  if (project.source_host && project.source_host !== 'local') params.set('source', project.source_host);
  if (tab) params.set('tab', tab);
  const query = params.toString();
  return `/projects/${encodeURIComponent(project.name)}${query ? `?${query}` : ''}`;
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

function StatCard({ label, value, active, title, onClick }) {
  return (
    <button type="button" title={title} onClick={onClick} className={`section-panel py-4 text-left transition hover:border-blue-300 hover:bg-blue-50 ${active ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-100' : ''}`}>
      <div className="text-2xl font-semibold text-gray-950">{value}</div>
      <div className="text-sm text-gray-500">{label}</div>
    </button>
  );
}

function formatDate(value) {
  if (!value) return 'none';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'none';
  return date.toLocaleString();
}

function Field({ label, title, children }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-gray-700" title={title}>{label}</span>
      {children}
    </label>
  );
}

function Badge({ tone = 'gray', children }) {
  const tones = {
    gray: 'bg-gray-100 text-gray-700',
    green: 'bg-green-100 text-green-800',
    red: 'bg-red-100 text-red-800',
    amber: 'bg-amber-100 text-amber-800',
    blue: 'bg-blue-100 text-blue-800',
    cyan: 'bg-cyan-100 text-cyan-800',
    violet: 'bg-violet-100 text-violet-800',
  };
  return <span className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${tones[tone] || tones.gray}`}>{children}</span>;
}

function ActionResult({ result, onDismiss }) {
  const tone = result.status === 'running' ? 'border-blue-300 bg-blue-50 text-blue-900' :
    result.status === 'error' ? 'border-red-300 bg-red-50 text-red-900' :
    'border-green-300 bg-green-50 text-green-900';
  const icon = result.status === 'running' ? <span className="spinner" aria-hidden="true"></span>
    : result.status === 'error' ? <span aria-hidden="true">✖</span>
    : <span aria-hidden="true">✓</span>;
  // Bulk actions return { results:[{project, action, success, output, exit_code}], total, success, failed }
  const bulk = result.result && Array.isArray(result.result.results) ? result.result : null;
  const failedProjects = bulk ? bulk.results.filter(r => !r.success) : [];
  const succeededProjects = bulk ? bulk.results.filter(r => r.success) : [];
  const [showFailed, setShowFailed] = useState(true);
  const [showSucceeded, setShowSucceeded] = useState(() => result.label?.startsWith('update'));
  const output = result.job?.output || result.result?.output || '';
  useEffect(() => {
    if (result.status !== 'done' || bulk || output) return undefined;
    const timer = window.setTimeout(onDismiss, 6000);
    return () => window.clearTimeout(timer);
  }, [result.status, result.label, bulk, output, onDismiss]);
  // Sticky-tail the single-job output pane while the action is running.
  // Once status flips off "running" the hook stops forcing scroll so
  // users can browse the finished log without being yanked to the end.
  const outputPreRef = useFollowingScroll(output.length, result.status === 'running');
  return (
    <div className={`sticky top-2 z-30 rounded-md border-2 px-4 py-3 text-sm shadow-lg ${tone}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-base font-semibold">
            {icon}
            <span>
              {result.status === 'running' ? `Running ${result.label}…`
                : result.status === 'error' ? `Error during ${result.label}`
                : bulk ? `${result.label}: ${bulk.success} succeeded, ${bulk.failed} failed (of ${bulk.total})`
                : `${result.label} completed`}
            </span>
          </div>
          {result.error && <div className="mt-1 font-mono text-xs">{result.error}</div>}
          {!bulk && <PortConflictWarning result={{...result, ...result.result, ...result.job, error: result.job?.error || result.result?.error || result.error}} />}
          {result.job && <div className="mt-1 text-xs">Session: <span className="font-mono">{result.job.id}</span> · {result.job.status}{typeof result.job.exit_code === 'number' && ` · exit ${result.job.exit_code}`}</div>}
          {bulk && failedProjects.length > 0 && (
            <div className="mt-2">
              <button type="button" onClick={() => setShowFailed(!showFailed)} className="text-xs font-medium underline" title="Toggle failed project details.">
                {showFailed ? 'Hide' : 'Show'} {failedProjects.length} failure{failedProjects.length === 1 ? '' : 's'}
              </button>
              {showFailed && (
                <ul className="mt-1 space-y-2">
                  {failedProjects.map((r, i) => (
                    <li key={`f${i}`} className="rounded bg-red-100/60 p-2">
                      <div className="font-mono text-xs font-semibold">{r.project} — {r.action} (exit {r.exit_code ?? '?'})</div>
                      <PortConflictWarning result={r} />
                      {r.output && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 font-mono text-[11px] text-gray-100">{outputTail(r.output)}</pre>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {bulk && succeededProjects.length > 0 && (
            <div className="mt-2">
              <button type="button" onClick={() => setShowSucceeded(!showSucceeded)} className="text-xs font-medium underline" title="Toggle succeeded project details.">
                {showSucceeded ? 'Hide' : 'Show'} {succeededProjects.length} success{succeededProjects.length === 1 ? '' : 'es'}
              </button>
              {showSucceeded && (
                <ul className="mt-1 space-y-2">
                  {succeededProjects.map((r, i) => (
                    <li key={`s${i}`} className="rounded bg-green-100/60 p-2">
                      <div className="font-mono text-xs font-semibold">{r.project} — {r.action} (exit {r.exit_code ?? 0})</div>
                      {r.output && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 font-mono text-[11px] text-gray-100">{outputTail(r.output)}</pre>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {!bulk && (result.job || output) && (
            <pre ref={outputPreRef} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">
              {output || (result.status === 'running' ? 'Waiting for Docker command output…' : 'Command completed without output.')}
            </pre>
          )}
        </div>
        <button title="Dismiss this message." onClick={onDismiss} className="mini-button">Dismiss</button>
      </div>
    </div>
  );
}
