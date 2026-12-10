import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { auth, users, backup, projects, agents, schedules, jobsForSource, registries, dockerSettings, ssl as sslApi, firewall as firewallApi, totp as totpApi, envSettings, proxy as proxyApi, system } from '../api/client';
import { getThemePreference, setThemePreference } from '../theme';
import { buildDockerConfig, formFromDockerConfig, pruneMap } from '../utils/dockerSettings';
import BackupEndpointTestStatus, { backupEndpointTestState } from '../components/BackupEndpointTestStatus.js';

const ACTIONS = [
  { key: 'check', label: 'Check for updates' },
  { key: 'update', label: 'Update' },
  { key: 'pull', label: 'Pull' },
  { key: 'up', label: 'Start' },
  { key: 'restart', label: 'Restart' },
  { key: 'down', label: 'Stop' },
  { key: 'status', label: 'Status' },
  { key: 'prune-system-all', label: 'Full system prune (--all + volumes)' },
];

function hostFromURL(rawURL) {
  try {
    return rawURL ? new URL(rawURL).hostname : '';
  } catch {
    return '';
  }
}

function configuredOrBrowserHost(configuredHost) {
  return configuredHost || (typeof window !== 'undefined' ? window.location.hostname : '');
}

const DESTINATION_TYPES = [
  { value: 'local', label: 'Linux path' },
  { value: 'mount', label: 'Mounted path' },
  { value: 'cifs', label: 'CIFS mount' },
  { value: 'nfs', label: 'NFS mount' },
  { value: 'sftp', label: 'SFTP' },
  { value: 'ftp', label: 'FTP' },
  { value: 's3', label: 'S3' },
];

const emptyDestinationForm = {
  id: 0,
  name: '',
  type: 'local',
  enabled: true,
  config: {
    path: '',
    host: '',
    port: '',
    username: '',
    remote_path: '',
    key_file: '',
    bucket: '',
    prefix: '',
    endpoint: '',
    region: '',
    provider: 'Other',
  },
  secrets: {
    password: '',
    private_key: '',
    access_key_id: '',
    secret_access_key: '',
  },
};

const emptyScheduleForm = {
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
  confirm_destructive: false,
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const emptyAgentForm = { id: 0, name: '', base_url: '', mode: 'callback', token: '', enabled: true };

const emptyDockerForm = {
  live_restore: false,
  log_driver: 'json-file',
  log_max_size: '10m',
  log_max_file: '3',
  dns: '',
  registry_mirrors: '',
  insecure_registries: '',
  default_address_pools: '',
  bip: '',
  ipv6: false,
  fixed_cidr_v6: '',
  expose_tcp: false,
  tcp_bind: '127.0.0.1',
  tcp_port: '2376',
};

export default function Settings() {
  const [me, setMe] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [gpuInfo, setGpuInfo] = useState(null);
  const [gpuTest, setGpuTest] = useState(null);
  const [gpuTesting, setGpuTesting] = useState(false);
  const [gpuSetup, setGpuSetup] = useState(null);
  const [gpuBusy, setGpuBusy] = useState('');
  const [gpuSetupResult, setGpuSetupResult] = useState(null);
  const [osStatus, setOsStatus] = useState(null);
  const [osBusy, setOsBusy] = useState('');
  const [osResult, setOsResult] = useState(null);
  const [osSearchTerm, setOsSearchTerm] = useState('');
  const [osSearchOut, setOsSearchOut] = useState(null);
  const [osInstallPkg, setOsInstallPkg] = useState('');
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateBusy, setUpdateBusy] = useState('');
  const [updateResult, setUpdateResult] = useState(null);
  const [updateView, setUpdateView] = useState('latest');
  const [updateHistory, setUpdateHistory] = useState(null);
  const [updateHistoryRun, setUpdateHistoryRun] = useState(null);
  const [updateHistoryBusy, setUpdateHistoryBusy] = useState('');
  const [serverNameInput, setServerNameInput] = useState(null);
  const [gpuHostName, setGpuHostName] = useState('');
  const [serverNameSaved, setServerNameSaved] = useState(false);
  const [savingServerName, setSavingServerName] = useState(false);
  const [userList, setUserList] = useState([]);
  const [destinationList, setDestinationList] = useState([]);
  const [destinationTests, setDestinationTests] = useState({});
  const [projectList, setProjectList] = useState([]);
  const [agentList, setAgentList] = useState([]);
  const [agentProjects, setAgentProjects] = useState({});
  const [scheduleList, setScheduleList] = useState([]);
  const [scheduleRuns, setScheduleRuns] = useState([]);
  const [scheduleServerFilter, setScheduleServerFilter] = useState('all');
  const [scheduleActionResult, setScheduleActionResult] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState({ username: '', password: '', role: 'operator' });
  const [resetForm, setResetForm] = useState({ username: '', password: '' });
  const [changeMyPasswordForm, setChangeMyPasswordForm] = useState({ current: '', next: '', confirm: '' });
  const [destinationForm, setDestinationForm] = useState(emptyDestinationForm);
  const [destinationFormOpen, setDestinationFormOpen] = useState(false);
  const [destinationPublicKey, setDestinationPublicKey] = useState('');
  const [scheduleForm, setScheduleForm] = useState(emptyScheduleForm);
  const [agentForm, setAgentForm] = useState(emptyAgentForm);
  const [agentFormOpen, setAgentFormOpen] = useState(false);
  const [registryForm, setRegistryForm] = useState({ registry: '', username: '', password: '' });
  const [dockerHubForm, setDockerHubForm] = useState({ username: '', password: '' });
  const [savedRegistries, setSavedRegistries] = useState([]);
  const [dockerForm, setDockerForm] = useState(emptyDockerForm);
  const [dockerRaw, setDockerRaw] = useState('{}\n');
  const [dockerStatus, setDockerStatus] = useState(null);
  const [sslInfo, setSslInfo] = useState(null);
  const [sslLoading, setSslLoading] = useState(false);
  const [sslSelfSignedForm, setSslSelfSignedForm] = useState({ cn: '', extra_sans: '', days: 3650 });
  const [sslLeForm, setSslLeForm] = useState({ domain: '', email: '', staging: false });
  const [theme, setTheme] = useState(getThemePreference());
  const [controllerUrl, setControllerUrl] = useState(() => {
    try {
      const saved = localStorage.getItem('cm_controller_url');
      if (saved) return saved;
    } catch {}
    return typeof window !== 'undefined' ? window.location.origin : '';
  });
  const [copiedKey, setCopiedKey] = useState('');
  const [setupMode, setSetupMode] = useState(() => {
    try { return localStorage.getItem('cm_agent_setup_mode') || 'callback'; } catch { return 'callback'; }
  });
  const [firewallStatus, setFirewallStatus] = useState(null);
  const [firewallAllow, setFirewallAllow] = useState([]);
  const [firewallDeny, setFirewallDeny] = useState([]);
  const [firewallLog, setFirewallLog] = useState('');
  const [firewallLogLines, setFirewallLogLines] = useState(200);
  const [firewallConfigName, setFirewallConfigName] = useState('csf.conf');
  const [firewallConfigContent, setFirewallConfigContent] = useState('');
  const [firewallConfigDirty, setFirewallConfigDirty] = useState(false);
  const [firewallIPForm, setFirewallIPForm] = useState({ ip: '', comment: '' });
  const [firewallMyIP, setFirewallMyIP] = useState('');
  const [firewallBusy, setFirewallBusy] = useState(false);
  const [firewallConf, setFirewallConf] = useState(null);
  const [firewallConfForm, setFirewallConfForm] = useState({});
  const [generalSettings, setGeneralSettings] = useState(null);
  const [generalForm, setGeneralForm] = useState({});
  const [hostTz, setHostTz] = useState(null);
  const [rolledAPIKey, setRolledAPIKey] = useState('');
  const [npmStatus, setNpmStatus] = useState(null);
  // Keep credential fields blank. Example credentials belong in hints/placeholders
  // only; submitting them accidentally makes a real NPM instance look broken.
  const [npmForm, setNpmForm] = useState({ url: '', email: '', password: '' });
  const [npmHosts, setNpmHosts] = useState([]);
  const [npmSuggestions, setNpmSuggestions] = useState([]);
  const [npmHostForm, setNpmHostForm] = useState({ domain: '', forward_host: '', forward_port: '', forward_scheme: 'http' });
  const [configuredConnectionHost, setConfiguredConnectionHost] = useState('');
  // NPM's Docker gateway — the address that reaches host-published ports from
  // inside NPM without the public-IP hairpin (504). Used to prefill forwards.
  const [npmGateway, setNpmGateway] = useState('');
  const [totpEnrolling, setTotpEnrolling] = useState(false);
  const [totpEnrollData, setTotpEnrollData] = useState(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpBackupSaved, setTotpBackupSaved] = useState(false);
  const [totpDisablePassword, setTotpDisablePassword] = useState('');

  const admin = me?.role === 'admin';
  const tabs = useMemo(() => {
    const base = [{ key: 'account', label: 'Account', title: 'Theme, current user, and sign out.' }];
    if (!admin) return base;
    return [
      ...base,
      { key: 'general', label: 'General', title: 'Ports, cache, API key, and host settings.' },
      { key: 'users', label: 'Users', title: 'Manage dashboard users and passwords.' },
      { key: 'agents', label: 'Agents', title: 'Register and edit remote Stack Manager agents.' },
      { key: 'schedules', label: 'Schedules', title: 'Schedule project actions and host cleanup.' },
      { key: 'registries', label: 'Registry Logins', title: 'Docker Hub account and private registry logins.' },
      { key: 'docker', label: 'Docker Settings', title: 'Edit Docker daemon.json settings for this host.' },
      { key: 'gpu', label: 'GPU', title: 'Detect and test NVIDIA GPU passthrough for AI stacks.' },
      { key: 'os', label: 'OS Updates', title: 'Update the base OS (apt) on this host.' },
      { key: 'update', label: 'Update', title: 'Update Stack Manager itself to the latest code.' },
      { key: 'ssl', label: 'SSL / TLS', title: 'View, regenerate, or switch the TLS cert (self-signed or Let’s Encrypt).' },
      { key: 'backups', label: 'Backup Endpoints', title: 'Configure local and remote backup destinations.' },
      { key: 'firewall', label: 'Firewall', title: 'ConfigServer Firewall (csf/lfd) install, monitor, and IP management.' },
      { key: 'proxy', label: 'Reverse Proxy', title: 'Set up Nginx Proxy Manager for domain-based HTTPS and proxying.' },
    ];
  }, [admin]);

  const requestedTab = searchParams.get('tab');
  const activeTab = tabs.some(tab => tab.key === requestedTab) ? requestedTab : 'account';
  const setActiveTab = (key) => {
    const params = new URLSearchParams(searchParams);
    if (key === 'account') params.delete('tab');
    else params.set('tab', key);
    setSearchParams(params, { replace: true });
  };

  const load = async () => {
    setError('');
    try {
      const meRes = await auth.me();
      setMe(meRes.data);
      if (meRes.data.role !== 'admin') return;
      const [usersRes, destinationsRes, projectsRes, agentsRes, schedulesRes, scheduleRunsRes] = await Promise.all([
        users.list(),
        backup.destinations(),
        projects.list({ include_inactive: 'true', running_only: 'false', source: 'local' }),
        agents.list(),
        schedules.list(),
        schedules.history(),
      ]);
      setUserList(usersRes.data || []);
      setDestinationList(destinationsRes.data || []);
      setProjectList(projectsRes.data || []);
      setAgentList(agentsRes.data || []);
      setScheduleList(schedulesRes.data || []);
      setScheduleRuns(scheduleRunsRes.data || []);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (admin && activeTab === 'docker') loadDockerSettings();
  }, [admin, activeTab]);

  useEffect(() => {
    if (admin && activeTab === 'gpu') {
      if (!gpuInfo) system.gpu().then(r => setGpuInfo(r.data)).catch(() => setGpuInfo({ available: false }));
      if (!gpuSetup) system.gpuSetupStatus().then(r => setGpuSetup(r.data)).catch(() => setGpuSetup({ helper_installed: false }));
      if (!gpuHostName) system.info().then(r => setGpuHostName(r.data?.server_name || r.data?.connection_host || '')).catch(() => {});
    }
  }, [admin, activeTab]);

  const refreshGpuSetup = () => system.gpuSetupStatus().then(r => setGpuSetup(r.data)).catch(() => {});

  const gpuHostLabel = gpuHostName || 'this controller';
  const runGpuInstall = async () => {
    if (!window.confirm(`Install the NVIDIA driver and container toolkit on ${gpuHostLabel}?\n\nThis panel always acts on the controller you are signed in to, not on a server picked elsewhere in the dashboard.`)) return;
    setGpuBusy('install'); setGpuSetupResult(null);
    try {
      const r = await system.gpuSetupInstall();
      setGpuSetupResult(r.data);
      refreshGpuSetup();
    } catch (err) { setGpuSetupResult({ success: false, error: err.message }); }
    finally { setGpuBusy(''); }
  };

  const runGpuReboot = async () => {
    if (!window.confirm(`Reboot ${gpuHostLabel} now? The dashboard will be briefly unavailable while it restarts.`)) return;
    setGpuBusy('reboot');
    try { await system.gpuSetupReboot(); setGpuSetupResult({ success: true, output: 'Reboot initiated — reconnect in a minute.' }); }
    catch (err) { setGpuSetupResult({ success: false, error: err.message }); }
    finally { setGpuBusy(''); }
  };

  const runGpuUninstall = async () => {
    if (!window.confirm(`Remove the NVIDIA driver and container toolkit from ${gpuHostLabel}? (For re-testing the install.)`)) return;
    setGpuBusy('uninstall'); setGpuSetupResult(null);
    try { const r = await system.gpuSetupUninstall(); setGpuSetupResult(r.data); refreshGpuSetup(); }
    catch (err) { setGpuSetupResult({ success: false, error: err.message }); }
    finally { setGpuBusy(''); }
  };

  useEffect(() => {
    if (admin && activeTab === 'os' && !osStatus) {
      runOsCheck();
      system.osUpgradeStatus().then(r => {
        if (r.data?.state === 'queued' || r.data?.state === 'running') {
          setOsResult(r.data);
          setOsBusy('upgrade');
          pollOsUpgrade();
        }
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, activeTab]);

  const runOsCheck = async (preserveResult = false) => {
    setOsBusy('check');
    if (!preserveResult) setOsResult(null);
    try { const r = await system.osStatus(); setOsStatus(r.data); }
    catch (err) {
      if (!preserveResult) setOsResult({ ...(err.data || {}), success: false, error: err.message });
    }
    finally { setOsBusy(''); }
  };
  const pollOsUpgrade = (attempt = 0) => {
    window.setTimeout(async () => {
      try {
        const r = await system.osUpgradeStatus();
        const status = r.data || {};
        setOsResult(status);
        if (status.state === 'queued' || status.state === 'running') {
          setOsBusy('upgrade');
          pollOsUpgrade(attempt + 1);
          return;
        }
        setOsBusy('');
        await runOsCheck(true);
      } catch (err) {
        // A Docker package upgrade can briefly make the API unreachable while
        // the daemon restarts. Keep polling the host-persisted job state.
        if (attempt < 2400) {
          setOsResult({ state: 'running', success: false, output: 'Upgrade is running; waiting for the Stack Manager API to reconnect…' });
          setOsBusy('upgrade');
          pollOsUpgrade(attempt + 1);
        } else {
          setOsBusy('');
          setOsResult({ ...(err.data || {}), success: false, error: `Could not read upgrade status: ${err.message}` });
        }
      }
    }, 3000);
  };
  const runOsUpgrade = async () => {
    if (!window.confirm('Run a full base-OS upgrade (apt update + dist-upgrade + autoremove) on this host? This can take a while.')) return;
    setOsBusy('upgrade'); setOsResult(null);
    try { const r = await system.osUpgrade(); setOsResult(r.data); pollOsUpgrade(); }
    catch (err) { setOsResult({ ...(err.data || {}), success: false, error: err.message }); }
    finally { setOsBusy(''); }
  };
  const runOsAutoremove = async () => {
    setOsBusy('autoremove'); setOsResult(null);
    try { const r = await system.osAutoremove(); setOsResult(r.data); }
    catch (err) { setOsResult({ ...(err.data || {}), success: false, error: err.message }); }
    finally { setOsBusy(''); }
  };
  const runOsSearch = async () => {
    if (!osSearchTerm.trim()) return;
    setOsBusy('search'); setOsSearchOut(null);
    try { const r = await system.osSearch(osSearchTerm.trim()); setOsSearchOut(r.data); }
    catch (err) { setOsSearchOut({ ...(err.data || {}), success: false, error: err.message }); }
    finally { setOsBusy(''); }
  };
  const runOsInstall = async () => {
    if (!osInstallPkg.trim()) return;
    if (!window.confirm(`Install package "${osInstallPkg.trim()}" on this host via apt?`)) return;
    setOsBusy('install'); setOsResult(null);
    try { const r = await system.osInstall(osInstallPkg.trim()); setOsResult(r.data); }
    catch (err) { setOsResult({ ...(err.data || {}), success: false, error: err.message }); }
    finally { setOsBusy(''); }
  };

  const prepareLEPorts = async () => {
    if (!window.confirm('Set WEB_HTTP_PORT=80 and WEB_SSL_PORT=443 in .env for Let’s Encrypt?\n\nYou must restart the stack afterward (make docker-up, or docker compose --env-file .env up -d) for the ports to change — the dashboard will then move to https://<host>/ on 443, and port 80 must be reachable from the internet for the HTTP-01 challenge.')) return;
    try {
      await envSettings.save({ web_http_port: '80', web_ssl_port: '443' });
      showMessage('Ports set to 80/443 in .env. Restart the stack to apply (make docker-up). The dashboard will then be at https://<host>/.');
      if (typeof loadGeneralSettings === 'function') loadGeneralSettings();
      loadSslInfo();
    } catch (err) { showError(err); }
  };

  useEffect(() => {
    if (admin && activeTab === 'update' && !updateInfo) runUpdateCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, activeTab]);

  const runUpdateCheck = async () => {
    setUpdateBusy('check');
    try {
      const [status, progress] = await Promise.all([system.updateStatus(), system.updateProgress()]);
      setUpdateInfo(status.data);
      // A pipeline-managed host never runs the button update, so any log on
      // it predates the move to CI; showing it here read like a fresh failure.
      // It stays available under History.
      const pipelineManaged = status.data?.vcs === 'ci' || status.data?.vcs === 'none';
      if (progress.data?.running || (!pipelineManaged && progress.data?.output)) setUpdateResult(progress.data);
      return status.data;
    }
    catch (err) { setUpdateInfo({ error: err.message }); }
    finally { setUpdateBusy(''); }
  };
  const followSelfUpdate = async (previousOutput = '') => {
    const deadline = Date.now() + (15 * 60 * 1000);
    let sawProgress = false;
    while (Date.now() < deadline) {
      try {
        const r = await system.updateProgress();
        const progress = r.data || {};
        sawProgress = sawProgress || Boolean(progress.running) || (Boolean(progress.output) && progress.output !== previousOutput);
        setUpdateResult(progress);
        if (sawProgress && !progress.running) {
          if (progress.error) return;
          const latest = await runUpdateCheck();
          const info = await system.info();
          const runningVersion = info.data?.version || '';
          if (!latest?.local || !runningVersion) {
            setUpdateResult({ ...progress, running: false, error: 'Update finished, but Stack Manager could not verify the fetched commit against the running version.' });
            return;
          }
          if (!runningVersion.endsWith(`+${latest.local}`)) {
            setUpdateResult({ ...progress, running: false, error: `Update rebuilt the checkout at ${latest.local}, but the running Stack Manager reports ${runningVersion || 'an unknown version'}.` });
            return;
          }
          setUpdateResult({ ...progress, running: false, note: `Update completed and verified: v${runningVersion}.` });
          window.dispatchEvent(new Event('stack-manager-version-refresh'));
          return;
        }
      } catch {
        // The API is expected to disappear briefly while its own containers
        // are recreated. Keep polling so the same page resumes the live log.
      }
      await new Promise(resolve => window.setTimeout(resolve, 2000));
    }
    setUpdateResult(previous => ({ ...(previous || {}), running: false, error: 'Timed out waiting for the update to finish. Check the last output below.' }));
  };
  const loadUpdateHistory = async () => {
    setUpdateHistoryBusy('list');
    try {
      const r = await system.updateHistory();
      setUpdateHistory(r.data?.runs || []);
    } catch (err) { setUpdateHistory({ error: err.message }); }
    finally { setUpdateHistoryBusy(''); }
  };
  const openUpdateHistoryRun = async (run) => {
    if (updateHistoryRun?.id === run.id) { setUpdateHistoryRun(null); return; }
    setUpdateHistoryBusy(run.id);
    try {
      const r = await system.updateHistoryRun(run.id);
      setUpdateHistoryRun({ ...run, output: r.data?.output || '' });
    } catch (err) { setUpdateHistoryRun({ ...run, error: err.message }); }
    finally { setUpdateHistoryBusy(''); }
  };
  const showUpdateView = (view) => {
    setUpdateView(view);
    if (view === 'history') { setUpdateHistoryRun(null); void loadUpdateHistory(); }
  };
  const runSelfUpdate = async () => {
    if (!window.confirm('Update Stack Manager to the latest code now?\n\nThis fetches and hard-resets the deploy tree to the tracked upstream and rebuilds the stack. The dashboard will briefly go down — reconnect in a few minutes. Any uncommitted local changes in the deploy tree on the host are discarded.')) return;
    setUpdateBusy('update'); setUpdateResult(null);
    try {
      const before = await system.updateProgress().catch(() => ({ data: {} }));
      const r = await system.selfUpdate();
      setUpdateResult({ ...r.data, running: true });
      void followSelfUpdate(before.data?.output || '');
    }
    catch (err) { setUpdateResult({ error: err.message }); }
    finally { setUpdateBusy(''); }
  };

  useEffect(() => {
    if (admin && activeTab === 'general' && serverNameInput === null) {
      system.info().then(r => setServerNameInput(r.data?.server_name || '')).catch(() => setServerNameInput(''));
    }
  }, [admin, activeTab]);

  const saveServerName = async () => {
    setSavingServerName(true);
    setServerNameSaved(false);
    try {
      const r = await system.setName(serverNameInput || '');
      setServerNameInput(r.data?.server_name || '');
      setServerNameSaved(true);
    } catch { /* leave field as-is */ } finally {
      setSavingServerName(false);
    }
  };

  const runGpuTest = async () => {
    setGpuTesting(true);
    setGpuTest(null);
    try {
      const res = await system.gpuTest();
      setGpuTest(res.data);
      if (res.data?.success) setGpuInfo(g => ({ ...(g || {}), available: true }));
    } catch (err) {
      setGpuTest({ success: false, error: err.message, output: '' });
    } finally {
      setGpuTesting(false);
    }
  };

  useEffect(() => {
    if (admin && activeTab === 'ssl') loadSslInfo();
  }, [admin, activeTab]);

  useEffect(() => {
    if (admin && activeTab === 'registries') loadSavedRegistries();
  }, [admin, activeTab]);

  useEffect(() => {
    if (admin && activeTab === 'proxy') loadProxyStatus();
  }, [admin, activeTab]);

  const loadProxyStatus = async () => {
    try {
      const res = await proxyApi.status();
      setNpmStatus(res.data);
      system.info()
        .then(info => setConfiguredConnectionHost(info.data?.connection_host || hostFromURL(info.data?.host_url || '') || ''))
        .catch(() => setConfiguredConnectionHost(''));
      if (res.data?.connected) {
        const [hostsRes, sugRes, gwRes] = await Promise.all([
          proxyApi.listHosts().catch(() => ({ data: [] })),
          proxyApi.suggestions().catch(() => ({ data: [] })),
          proxyApi.forwardHost().catch(() => ({ data: {} })),
        ]);
        setNpmHosts(Array.isArray(hostsRes.data) ? hostsRes.data : hostsRes.data ? [hostsRes.data] : []);
        setNpmSuggestions(sugRes.data || []);
        setNpmGateway(gwRes.data?.forward_host || '');
      }
    } catch (err) { showError(err); }
  };

  const connectNpm = async () => {
    try {
      await proxyApi.configure(npmForm.url, npmForm.email, npmForm.password);
      showMessage('Connected to Nginx Proxy Manager.');
      setNpmForm({ ...npmForm, password: '' });
      loadProxyStatus();
    } catch (err) { showError(err); }
  };

  const disconnectNpm = async () => {
    if (!window.confirm('Disconnect Stack Manager from Nginx Proxy Manager? NPM and its proxy hosts are left untouched — this only forgets the saved connection here.')) return;
    try {
      await proxyApi.disconnect();
      showMessage('Disconnected from Nginx Proxy Manager.');
      setNpmForm({ url: '', email: '', password: '' });
      loadProxyStatus();
    } catch (err) { showError(err); }
  };

  const [deployingNpm, setDeployingNpm] = useState(false);
  const [npmCreds, setNpmCreds] = useState(null);
  const deployNpm = async () => {
    setDeployingNpm(true);
    setNpmCreds(null);
    try {
      const res = await proxyApi.deploy();
      if (res.data?.auto_configured) {
        // NPM was auto-initialized and connected over localhost. Surface the
        // generated password persistently so the operator can save it.
        setNpmCreds({ url: res.data.url, login: res.data.login, password: res.data.password });
        setNpmForm({ url: res.data.url || 'http://localhost:81', email: '', password: '' });
        showMessage('Nginx Proxy Manager deployed and auto-connected. Save the generated password shown below.');
      } else {
        showMessage(`Nginx Proxy Manager deployed. Connect with ${res.data?.default_login || 'admin@example.com'} / ${res.data?.default_password || 'changeme'}.`);
        setNpmForm({ url: 'http://localhost:81', email: '', password: '' });
      }
      loadProxyStatus();
    } catch (err) { showError(err); }
    finally { setDeployingNpm(false); }
  };

  // One-click: proxy the Stack Manager dashboard itself. Forwards to the host
  // and HTTPS port this browser is on (the web container terminates TLS).
  const proxyThisUI = () => {
    const host = configuredOrBrowserHost(configuredConnectionHost);
    setNpmHostForm({
      domain: '',
      // Use NPM's Docker gateway (reaches this host's published ports from inside
      // NPM without the public-IP hairpin), falling back to the configured host.
      forward_host: npmGateway || host,
      forward_port: window.location.port || '8993',
      forward_scheme: 'https',
    });
    showMessage('Filled the form to proxy this Stack Manager UI' + (npmGateway ? ` (forwarding via the Docker gateway ${npmGateway}, no hairpin)` : '') + '. Enter the domain you want, then Create Proxy Host.');
  };

  // Put NPM's own admin UI behind HTTPS via a subdomain, so you stop using the
  // insecure http://host:81. NPM proxies to its own admin (127.0.0.1:81 inside
  // the NPM container).
  const secureNpmAdmin = () => {
    setNpmHostForm({
      domain: '',
      forward_host: '127.0.0.1',
      forward_port: '81',
      forward_scheme: 'http',
      letsencrypt: true,
      letsencrypt_email: npmHostForm.letsencrypt_email || '',
    });
    showMessage('Filled the form to put NPM’s admin UI on HTTPS. Enter a domain (e.g. npm.yourdomain), add your email, and Create Proxy Host — then open NPM at https://<that domain> instead of :81.');
  };

  const createProxyHost = async () => {
    const domain = npmHostForm.domain.trim();
    if (!domain || !npmHostForm.forward_host || !npmHostForm.forward_port) {
      showError(new Error('Domain, forward host, and forward port are required.')); return;
    }
    const wantsLE = npmHostForm.letsencrypt;
    if (wantsLE && !npmHostForm.letsencrypt_email?.trim()) {
      showError(new Error('An email is required to request a Let’s Encrypt certificate.')); return;
    }
    try {
      // NPM provisions a Let's Encrypt cert inline when certificate_id is "new"
      // plus the letsencrypt meta. The domain must publicly resolve to this host
      // and port 80 must be reachable for the HTTP-01 challenge.
      await proxyApi.createHost({
        domain_names: [domain],
        forward_scheme: npmHostForm.forward_scheme || 'http',
        forward_host: npmHostForm.forward_host.trim(),
        forward_port: Number(npmHostForm.forward_port),
        enabled: true,
        block_exploits: true,
        allow_websocket_upgrade: true,
        access_list_id: 0,
        certificate_id: wantsLE ? 'new' : 0,
        ssl_forced: wantsLE,
        http2_support: wantsLE,
        hsts_enabled: false,
        hsts_subdomains: false,
        meta: wantsLE
          ? { letsencrypt_email: npmHostForm.letsencrypt_email.trim(), letsencrypt_agree: true, dns_challenge: false }
          : { letsencrypt_agree: false, dns_challenge: false },
        advanced_config: '',
        locations: [],
        caching_enabled: false,
      });
      showMessage(wantsLE
        ? `Proxy host ${domain} created; Let’s Encrypt certificate requested (needs public DNS + port 80).`
        : `Proxy host ${domain} created.`);
      setNpmHostForm({ domain: '', forward_host: '', forward_port: '', forward_scheme: 'http', letsencrypt: false, letsencrypt_email: npmHostForm.letsencrypt_email || '' });
      await loadProxyStatus();
    } catch (err) { showError(err); }
  };

  const deleteProxyHost = async (id, domains) => {
    if (!window.confirm(`Delete proxy host ${domains}?`)) return;
    try {
      await proxyApi.deleteHost(id);
      showMessage(`Deleted proxy host ${domains}.`);
      loadProxyStatus();
    } catch (err) { showError(err); }
  };

  const toggleProxyHost = async (id, domains, enabled) => {
    if (!enabled && !window.confirm(`Disable proxy host ${domains}? Traffic to its domains will stop until it is enabled again.`)) return;
    try {
      await proxyApi.toggleHost(id, enabled);
      showMessage(`${enabled ? 'Enabled' : 'Disabled'} proxy host ${domains}.`);
      await loadProxyStatus();
    } catch (err) { showError(err); }
  };

  useEffect(() => {
    if (admin && activeTab === 'general') loadGeneralSettings();
  }, [admin, activeTab]);

  const loadGeneralSettings = async () => {
    try {
      const res = await envSettings.get();
      setGeneralSettings(res.data);
      setGeneralForm(res.data);
      setRolledAPIKey('');
      system.tzStatus().then(r => setHostTz(r.data)).catch(() => setHostTz(null));
    } catch (err) { showError(err); }
  };

  const saveGeneralSettings = async () => {
    try {
      const res = await envSettings.save(generalForm);
      // Also apply the timezone to the HOST system clock (Debian/Ubuntu) when it
      // differs from the host's current zone. The app setting is saved either
      // way; a missing host helper just surfaces the one-time install hint.
      let hostMsg = '';
      if (generalForm.tz && generalForm.tz !== hostTz?.tz) {
        try {
          const tzRes = await system.setTz(generalForm.tz);
          hostMsg = ` Host clock set to ${tzRes.data?.tz || generalForm.tz}.`;
        } catch (e) {
          hostMsg = ` (Saved, but host clock not changed: ${e?.message || 'timezone helper not installed'}.)`;
        }
      }
      showMessage('Settings saved.' + hostMsg + ' ' + (res.data?.warnings?.join(' ') || ''));
      loadGeneralSettings();
    } catch (err) { showError(err); }
  };

  const rollAPIKey = async () => {
    if (!window.confirm('Generate a new API key? Existing API-key scripts will need the new value. Session-based logins are not affected.')) return;
    try {
      const res = await envSettings.rollAPIKey();
      setRolledAPIKey(res.data?.api_key || '');
      showMessage(res.data?.warning || 'API key rolled.');
    } catch (err) { showError(err); }
  };

  useEffect(() => {
    if (admin && activeTab === 'firewall') loadFirewall();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, activeTab]);

  useEffect(() => {
    if (admin && activeTab === 'firewall' && firewallStatus?.installed) {
      loadFirewallConfig(firewallConfigName);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firewallConfigName, firewallStatus?.installed]);

  const loadFirewall = async () => {
    try {
      const [statusRes, myIpRes] = await Promise.all([firewallApi.status(), firewallApi.clientIP().catch(() => ({ data: {} }))]);
      setFirewallStatus(statusRes.data);
      setFirewallMyIP(myIpRes.data?.ip || '');
      if (statusRes.data?.installed) {
        await Promise.all([loadFirewallLists(), loadFirewallLog(firewallLogLines), loadFirewallConf()]);
      }
    } catch (err) {
      showError(err);
    }
  };

  const loadFirewallLists = async () => {
    try {
      const [allowRes, denyRes] = await Promise.all([firewallApi.listAllow(), firewallApi.listDeny()]);
      setFirewallAllow(allowRes.data?.entries || []);
      setFirewallDeny(denyRes.data?.entries || []);
    } catch (err) {
      showError(err);
    }
  };

  const loadFirewallLog = async (lines) => {
    try {
      const res = await firewallApi.tailLog(lines);
      setFirewallLog(res.data?.content || '');
    } catch (err) {
      showError(err);
    }
  };

  const loadFirewallConfig = async (name) => {
    try {
      const res = await firewallApi.readConfig(name);
      setFirewallConfigContent(res.data?.content || '');
      setFirewallConfigDirty(false);
    } catch (err) {
      showError(err);
    }
  };

  const installFirewall = async () => {
    if (!window.confirm('Install ConfigServer Firewall from Black-HOST/csf on this host? This changes host firewall state and may briefly interrupt connectivity.')) return;
    setFirewallBusy(true);
    try {
      const res = await firewallApi.install();
      showMessage(`Firewall install: ${res.data?.output?.trim() || 'ok'}`);
      await loadFirewall();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const uninstallFirewall = async () => {
    const typed = window.prompt('Type UNINSTALL to remove ConfigServer Firewall from this host.');
    if ((typed || '').toUpperCase() !== 'UNINSTALL') return;
    setFirewallBusy(true);
    try {
      const res = await firewallApi.uninstall();
      showMessage(`Firewall uninstall: ${res.data?.output?.trim() || 'ok'}`);
      await loadFirewall();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const restartFirewall = async () => {
    setFirewallBusy(true);
    try {
      const res = await firewallApi.restart();
      showMessage(`csf -r: ${res.data?.output?.trim() || 'ok'}`);
      await loadFirewall();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const reloadLFD = async () => {
    setFirewallBusy(true);
    try {
      const res = await firewallApi.reloadLFD();
      showMessage(`lfd reload: ${res.data?.output?.trim() || 'ok'}`);
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const submitFirewallIP = async (action) => {
    const ip = firewallIPForm.ip.trim();
    const comment = firewallIPForm.comment.trim();
    if (!ip || !comment) { showError(new Error('IP and comment are required')); return; }
    setFirewallBusy(true);
    try {
      if (action === 'allow') await firewallApi.allowIP(ip, comment);
      else await firewallApi.denyIP(ip, comment);
      showMessage(`${action} ${ip}: ok`);
      setFirewallIPForm({ ip: '', comment: '' });
      await loadFirewallLists();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const removeFirewallIP = async (ip) => {
    if (!window.confirm(`Remove ${ip} from allow and deny lists?`)) return;
    setFirewallBusy(true);
    try {
      await firewallApi.removeIP(ip);
      showMessage(`removed ${ip}`);
      await loadFirewallLists();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const allowMyIP = async () => {
    setFirewallBusy(true);
    try {
      const res = await firewallApi.allowMyIP();
      showMessage(`allowed ${res.data?.ip}: ${res.data?.output?.trim() || 'ok'}`);
      await loadFirewallLists();
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const loadFirewallConf = async () => {
    try {
      const res = await firewallApi.confSettings();
      setFirewallConf(res.data);
      setFirewallConfForm(res.data);
    } catch {}
  };

  const saveFirewallConf = async () => {
    setFirewallBusy(true);
    try {
      const res = await firewallApi.saveConfSettings(firewallConfForm);
      showMessage(res.data?.hint || 'Saved.');
      setFirewallConf(firewallConfForm);
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const saveFirewallConfig = async () => {
    if (!window.confirm(`Overwrite /etc/csf/${firewallConfigName}? A timestamped backup is kept under /var/backups/stack-manager-csf/.`)) return;
    setFirewallBusy(true);
    try {
      const res = await firewallApi.writeConfig(firewallConfigName, firewallConfigContent);
      showMessage(res.data?.output?.trim() || 'saved');
      setFirewallConfigDirty(false);
    } catch (err) { showError(err); } finally { setFirewallBusy(false); }
  };

  const loadSavedRegistries = async () => {
    try {
      const res = await registries.list();
      setSavedRegistries(res.data || []);
    } catch (err) {
      showError(err);
    }
  };

  const messageTimer = useRef(null);
  const showMessage = (text) => {
    setError('');
    setMessage(text);
    // Auto-dismiss the "saved" confirmation so it behaves like a toast.
    if (messageTimer.current) window.clearTimeout(messageTimer.current);
    messageTimer.current = window.setTimeout(() => setMessage(''), 4000);
  };

  const showError = (err) => {
    setMessage('');
    setError(err?.response?.data?.error || err?.response?.data?.message || err?.message || String(err));
  };

  const logout = async () => {
    await auth.logout().catch(() => {});
    localStorage.removeItem('cm_token');
    localStorage.removeItem('cm_user');
    localStorage.removeItem('cm_api_key');
    window.location.href = '/';
  };

  const createUser = async (event) => {
    event.preventDefault();
    try {
      await users.create(form);
      showMessage(`Created user ${form.username}`);
      setForm({ username: '', password: '', role: 'operator' });
      load();
    } catch (err) {
      showError(err);
    }
  };

  const resetPassword = async (event) => {
    event.preventDefault();
    try {
      await users.setPassword(resetForm.username, resetForm.password);
      showMessage(`Updated password for ${resetForm.username}`);
      setResetForm({ username: '', password: '' });
    } catch (err) {
      showError(err);
    }
  };

  const changeMyPassword = async (event) => {
    event.preventDefault();
    if (changeMyPasswordForm.next !== changeMyPasswordForm.confirm) {
      showError(new Error('New password and confirmation do not match.'));
      return;
    }
    if (changeMyPasswordForm.next.length < 12) {
      showError(new Error('New password must be at least 12 characters.'));
      return;
    }
    try {
      await auth.changePassword(changeMyPasswordForm.current, changeMyPasswordForm.next);
      showMessage('Password changed. Use the new password next time you sign in.');
      setChangeMyPasswordForm({ current: '', next: '', confirm: '' });
    } catch (err) {
      showError(err);
    }
  };

  const deleteUser = async (username) => {
    if (!window.confirm(`Delete user ${username}?`)) return;
    try {
      await users.delete(username);
      showMessage(`Deleted user ${username}`);
      load();
    } catch (err) {
      showError(err);
    }
  };

  const editAgent = (agent) => {
    setAgentForm({ id: agent.id, name: agent.name, base_url: agent.base_url || '', mode: agent.mode || (agent.base_url ? 'inbound' : 'callback'), token: '', enabled: Boolean(agent.enabled) });
    setAgentFormOpen(true);
  };

  const closeAgentForm = () => {
    setAgentFormOpen(false);
    setAgentForm(emptyAgentForm);
  };

  const saveAgent = async (event) => {
    event.preventDefault();
    try {
      const res = await agents.save(agentForm);
      showMessage(`Saved agent ${res.data.name}`);
      closeAgentForm();
      load();
    } catch (err) {
      showError(err);
    }
  };

  const deleteAgent = async (agent) => {
    if (!window.confirm(`Delete agent ${agent.name}? Schedules for this agent will also be removed.`)) return;
    try {
      await agents.delete(agent.id);
      showMessage(`Deleted agent ${agent.name}`);
      load();
    } catch (err) {
      showError(err);
    }
  };

  const loadAgentProjects = async (agentID) => {
    if (!agentID || agentProjects[agentID]) return;
    try {
      const res = await agents.projects(agentID);
      setAgentProjects(current => ({ ...current, [agentID]: res.data || [] }));
    } catch (err) {
      showError(err);
    }
  };

  const selectScheduleAgent = (agentID) => {
    setScheduleForm({ ...scheduleForm, agent_id: agentID, project: '' });
    loadAgentProjects(agentID);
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
      confirm_destructive: Boolean(scheduleForm.confirm_destructive),
    };
    try {
      const res = await schedules.save(body);
      showMessage(`Saved schedule for ${res.data.project}`);
      setScheduleForm(emptyScheduleForm);
      load();
    } catch (err) {
      showError(err);
    }
  };

  const editSchedule = (schedule) => {
    const agentID = schedule.agent_id ? String(schedule.agent_id) : '';
    setScheduleForm({
      id: schedule.id,
      agent_id: agentID,
      project: schedule.project,
      action: schedule.action || 'update',
      enabled: Boolean(schedule.enabled),
      cadence: schedule.cadence || 'interval',
      time_of_day: schedule.time_of_day || '03:00',
      day_of_week: schedule.day_of_week ?? 6,
      day_of_month: schedule.day_of_month ?? 1,
      interval_minutes: schedule.interval_minutes || 1440,
      timeout_seconds: schedule.timeout_seconds ?? 300,
      confirm_destructive: false,
    });
    loadAgentProjects(agentID);
  };

  const runSchedule = async (schedule) => {
    try {
      setScheduleActionResult({
        scheduleID: schedule.id,
        label: `${schedule.action || 'update'} ${schedule.project}`,
        status: 'running',
        job: { id: '', status: 'starting', output: '' },
      });
      const res = await schedules.run(schedule.id);
      const jobID = res.data?.last_job_id || '';
      if (!jobID) {
        throw new Error('The scheduler did not return a job ID.');
      }
      if (jobID.startsWith('agent-cmd-')) {
        setScheduleActionResult({
          scheduleID: schedule.id,
          label: `${schedule.action || 'update'} ${schedule.project}`,
          status: 'done',
          job: {
            id: jobID,
            status: 'queued',
            output: `Queued on ${schedule.agent_name || 'the callback agent'}. Output will appear in Scheduled Run History after the agent reports the result.`,
          },
        });
        load();
        return;
      }
      setScheduleActionResult({
        scheduleID: schedule.id,
        label: `${schedule.action || 'update'} ${schedule.project}`,
        status: 'running',
        job: { id: jobID, status: 'running', output: '' },
      });
      pollScheduleJob(schedule, jobID);
    } catch (err) {
      setScheduleActionResult({
        scheduleID: schedule.id,
        label: `${schedule.action || 'update'} ${schedule.project}`,
        status: 'error',
        error: err.message,
      });
    }
  };

  const pollScheduleJob = (schedule, jobID) => {
    const jobApi = jobsForSource(schedule.agent_id);
    const tick = async () => {
      try {
        const res = await jobApi.get(jobID);
        const job = res.data;
        const running = job.status === 'running';
        setScheduleActionResult({
          scheduleID: schedule.id,
          label: `${schedule.action || 'update'} ${schedule.project}`,
          status: running ? 'running' : job.success ? 'done' : 'error',
          job,
        });
        if (running) {
          window.setTimeout(tick, 1000);
        } else {
          load();
        }
      } catch (err) {
        setScheduleActionResult({
          scheduleID: schedule.id,
          label: `${schedule.action || 'update'} ${schedule.project}`,
          status: 'error',
          error: err.message,
          job: { id: jobID, status: 'unknown', output: '' },
        });
      }
    };
    window.setTimeout(tick, 300);
  };

  const deleteSchedule = async (schedule) => {
    if (!window.confirm(`Delete schedule for ${schedule.project}?`)) return;
    try {
      await schedules.delete(schedule.id);
      showMessage(`Deleted schedule for ${schedule.project}`);
      load();
    } catch (err) {
      showError(err);
    }
  };

  const loginRegistry = async (event) => {
    event.preventDefault();
    try {
      await registries.login(registryForm);
      showMessage(`Logged in to ${registryForm.registry || 'Docker Hub'}`);
      setRegistryForm({ registry: registryForm.registry, username: registryForm.username, password: '' });
      loadSavedRegistries();
    } catch (err) {
      showError(err);
    }
  };

  const loginDockerHub = async (event) => {
    event.preventDefault();
    try {
      await registries.login({ registry: '', username: dockerHubForm.username, password: dockerHubForm.password });
      showMessage(`Logged in to Docker Hub as ${dockerHubForm.username}`);
      setDockerHubForm({ username: dockerHubForm.username, password: '' });
      loadSavedRegistries();
    } catch (err) {
      showError(err);
    }
  };

  const editSavedRegistry = (login) => {
    if (login.registry === 'https://index.docker.io/v1/') {
      setDockerHubForm({ username: login.username, password: '' });
    } else {
      setRegistryForm({ registry: login.registry, username: login.username, password: '' });
    }
    showMessage(`Loaded ${login.display} into the form. Enter a new password/token and click Login to update.`);
  };

  const deleteSavedRegistry = async (login) => {
    if (!window.confirm(`Delete saved login for ${login.display}?`)) return;
    try {
      await registries.delete(login.registry);
      showMessage(`Removed saved login for ${login.display}`);
      loadSavedRegistries();
    } catch (err) {
      showError(err);
    }
  };

  const loadDockerSettings = async () => {
    try {
      const res = await dockerSettings.daemon();
      const data = res.data || {};
      setDockerStatus(data);
      setDockerRaw(data.raw || '{}\n');
      setDockerForm(formFromDockerConfig(data.config || {}));
    } catch (err) {
      showError(err);
    }
  };

  const saveDockerSettings = async (event) => {
    event.preventDefault();
    try {
      const config = buildDockerConfig(dockerRaw, dockerForm);
      const res = await dockerSettings.saveDaemon({ config });
      const data = res.data || {};
      setDockerStatus(data);
      setDockerRaw(data.raw || JSON.stringify(config, null, 2) + '\n');
      setDockerForm(formFromDockerConfig(data.config || config));
      showMessage(data.network_change
        ? 'Saved Docker network settings. Review the network migration instructions before applying them.'
        : 'Saved Docker daemon settings.');
    } catch (err) {
      showError(err);
    }
  };

  const restartDocker = async () => {
    if (!window.confirm('Restart Docker on the host? All containers will briefly stop. Containers with restart policies come back automatically.')) return;
    try {
      const res = await dockerSettings.restartDocker();
      showMessage(res.data?.status || 'Docker restarted.');
    } catch (err) {
      showError(err);
    }
  };

  const loadSslInfo = async () => {
    setSslLoading(true);
    try {
      const res = await sslApi.get();
      setSslInfo(res.data || null);
      if (res.data?.cn && !sslSelfSignedForm.cn) {
        setSslSelfSignedForm(f => ({ ...f, cn: res.data.cn }));
      }
      if (res.data?.domain && !sslLeForm.domain) {
        setSslLeForm(f => ({ ...f, domain: res.data.domain }));
      }
    } catch (err) {
      showError(err);
    } finally {
      setSslLoading(false);
    }
  };

  const regenerateSelfSigned = async (event) => {
    event.preventDefault();
    const cn = sslSelfSignedForm.cn.trim();
    if (!cn) { showError(new Error('Common name is required')); return; }
    if (!window.confirm(`Regenerate self-signed cert for ${cn}? nginx will reload in place.`)) return;
    try {
      const res = await sslApi.regenerateSelfSigned({
        cn,
        extra_sans: sslSelfSignedForm.extra_sans.split(',').map(s => s.trim()).filter(Boolean),
        days: Number(sslSelfSignedForm.days) || 3650,
      });
      const data = res.data || {};
      if (data.cert) setSslInfo(data.cert);
      const warn = data.reload_warning ? ` (${data.reload_warning})` : '';
      showMessage(`Regenerated self-signed cert${warn}.`);
    } catch (err) {
      showError(err);
    }
  };

  const enableLetsEncrypt = async (event) => {
    event.preventDefault();
    const domain = sslLeForm.domain.trim();
    const email = sslLeForm.email.trim();
    if (!domain || !email) { showError(new Error('Domain and email are required')); return; }
    if (!window.confirm(`Request a ${sslLeForm.staging ? 'staging' : 'production'} Let's Encrypt cert for ${domain}? This requires WEB_HTTP_PORT=80 and the box reachable on that port from the internet.`)) return;
    try {
      const res = await sslApi.enableLetsEncrypt({ domain, email, staging: sslLeForm.staging });
      const data = res.data || {};
      if (data.cert) setSslInfo(data.cert);
      const warn = data.reload_warning ? ` (${data.reload_warning})` : '';
      showMessage(`Let's Encrypt cert issued for ${domain}${warn}.`);
    } catch (err) {
      showError(err);
    }
  };

  const renewLetsEncrypt = async () => {
    if (!window.confirm('Attempt to renew the Let’s Encrypt cert now?')) return;
    try {
      const res = await sslApi.renewLetsEncrypt();
      const data = res.data || {};
      if (data.cert) setSslInfo(data.cert);
      showMessage('Renewal request completed. Check cert expiry above.');
    } catch (err) {
      showError(err);
    }
  };

  const setDestinationConfig = (key, value) => {
    setDestinationForm({ ...destinationForm, config: { ...destinationForm.config, [key]: value } });
  };

  const setDestinationSecret = (key, value) => {
    setDestinationForm({ ...destinationForm, secrets: { ...destinationForm.secrets, [key]: value } });
  };

  const editDestination = async (destination) => {
    setDestinationForm({
      ...emptyDestinationForm,
      id: destination.id,
      name: destination.name,
      type: destination.type,
      enabled: Boolean(destination.enabled),
      config: { ...emptyDestinationForm.config, ...(destination.config || {}) },
      secrets: { ...emptyDestinationForm.secrets },
    });
    setDestinationPublicKey('');
    setDestinationFormOpen(true);
    // Try to fetch the saved public key (SFTP only) so an edit can show
    // the same key the operator has to authorize on the remote side.
    if (destination.type === 'sftp') {
      try {
        const res = await backup.destinationPublicKey(destination.id);
        setDestinationPublicKey(res.data?.public_key || '');
      } catch { /* no key saved is fine */ }
    }
  };

  const closeDestinationForm = () => {
    setDestinationFormOpen(false);
    setDestinationForm(emptyDestinationForm);
    setDestinationPublicKey('');
  };

  const generateSSHKey = async () => {
    try {
      const res = await backup.generateSSHKey();
      const priv = res.data?.private_key || '';
      const pub = res.data?.public_key || '';
      setDestinationForm(current => ({
        ...current,
        secrets: { ...current.secrets, private_key: priv },
      }));
      setDestinationPublicKey(pub);
      showMessage('Ed25519 key generated. Save the endpoint, then copy the public key to the SFTP server.');
    } catch (err) {
      showError(err);
    }
  };

  const saveDestination = async (event) => {
    event.preventDefault();
    const body = {
      id: destinationForm.id || undefined,
      name: destinationForm.name,
      type: destinationForm.type,
      enabled: destinationForm.enabled,
      config: pruneMap(destinationForm.config),
      secrets: pruneMap(destinationForm.secrets),
    };
    try {
      const res = await backup.saveDestination(body);
      showMessage(`Saved backup endpoint ${res.data.name}`);
      closeDestinationForm();
      load();
    } catch (err) {
      showError(err);
    }
  };

  const testDestination = async (destination) => {
    setDestinationTests(current => ({ ...current, [destination.id]: { status: 'testing', message: 'Testing connection…' } }));
    try {
      const res = await backup.testDestination(destination.id);
      const result = backupEndpointTestState(res.data);
      setDestinationTests(current => ({ ...current, [destination.id]: result }));
      if (result.status === 'success') showMessage(`Backup endpoint ${destination.name}: success`);
      else showError(new Error(`Backup endpoint ${destination.name}: ${result.message}`));
    } catch (err) {
      setDestinationTests(current => ({ ...current, [destination.id]: backupEndpointTestState(null, err) }));
      showError(err);
    }
  };

  const deleteDestination = async (destination) => {
    if (!window.confirm(`Delete backup endpoint ${destination.name}? Existing backup files are not removed.`)) return;
    try {
      await backup.deleteDestination(destination.id);
      showMessage(`Deleted backup endpoint ${destination.name}`);
      load();
    } catch (err) {
      showError(err);
    }
  };

  const updateTheme = (value) => {
    setTheme(value);
    setThemePreference(value);
  };

  const updateControllerUrl = (value) => {
    setControllerUrl(value);
    try { localStorage.setItem('cm_controller_url', value); } catch {}
  };

  const updateSetupMode = (value) => {
    setSetupMode(value);
    try { localStorage.setItem('cm_agent_setup_mode', value); } catch {}
  };

  const copyToClipboard = async (key, text) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        // Fallback for insecure contexts (http://) where clipboard API is blocked.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-1000px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(current => (current === key ? '' : current)), 1500);
    } catch (err) {
      showError(err);
    }
  };

  const agentControllerHost = (controllerUrl || '').trim() || (typeof window !== 'undefined' ? window.location.origin : 'https://your-controller:8993');

  const availableProjects = scheduleForm.agent_id ? (agentProjects[scheduleForm.agent_id] || []) : projectList;
  const scheduleMatchesServer = (item) => {
    if (scheduleServerFilter === 'all') return true;
    if (scheduleServerFilter === 'local') return !item.agent_id;
    return String(item.agent_id || '') === scheduleServerFilter;
  };
  const visibleSchedules = scheduleList.filter(scheduleMatchesServer);
  const visibleScheduleRuns = scheduleRuns.filter(scheduleMatchesServer);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="section-panel">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-gray-950">Settings</h1>
            <p className="mt-1 text-sm text-gray-600">{me ? `${me.username} (${me.role})` : 'Loading account...'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {tabs.map(tab => (
              <button key={tab.key} type="button" onClick={() => setActiveTab(tab.key)} className={activeTab === tab.key ? 'btn-primary' : 'btn-secondary'} title={tab.title}>
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {(message || error) && (
        <div className="fixed bottom-4 right-4 z-50 w-full max-w-sm px-4 sm:px-0" role="status" aria-live="polite">
          <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm shadow-lg ${error ? 'border-red-300 bg-red-50 text-red-800' : 'border-green-300 bg-green-50 text-green-900'}`}>
            <span className="mt-0.5 shrink-0 font-semibold">{error ? '⚠' : '✓'}</span>
            <span className="min-w-0 flex-1 break-words">{error || message}</span>
            <button type="button" onClick={() => { setError(''); setMessage(''); }} className="shrink-0 text-lg leading-none opacity-60 hover:opacity-100" title="Dismiss">×</button>
          </div>
        </div>
      )}

      {activeTab === 'account' && (
        <div className="space-y-4">
          <div className="section-panel">
            <div className="grid gap-4 md:grid-cols-[1fr_300px] md:items-end">
              <div>
                <h2 className="text-lg font-semibold text-gray-950">Account</h2>
                <p className="mt-1 text-sm text-gray-600">
                  Signed in as <span className="font-mono">{me?.username || '…'}</span>{me?.role && <> · role <span className="font-mono">{me.role}</span></>}. Theme preference is saved in this browser.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm text-gray-700" title="Choose light, dark, or follow the operating system theme.">
                  Theme
                  <select value={theme} onChange={e => updateTheme(e.target.value)} className="input w-36">
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </select>
                </label>
                <button onClick={logout} className="btn-secondary">Sign Out</button>
              </div>
            </div>
          </div>

          <form onSubmit={changeMyPassword} className="section-panel space-y-3">
            <div>
              <h2 className="text-lg font-semibold text-gray-950">Change my password</h2>
              <p className="mt-1 text-sm text-gray-600">
                Rotates your login credential. Requires your current password so a stolen browser session can not change it without you.
              </p>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-sm">
                <span className="text-gray-700">Current password</span>
                <input
                  type="password"
                  className="input mt-1 w-full"
                  autoComplete="current-password"
                  value={changeMyPasswordForm.current}
                  onChange={e => setChangeMyPasswordForm({ ...changeMyPasswordForm, current: e.target.value })}
                  required
                />
              </label>
              <label className="text-sm">
                <span className="text-gray-700">New password (12+ chars)</span>
                <input
                  type="password"
                  className="input mt-1 w-full"
                  autoComplete="new-password"
                  value={changeMyPasswordForm.next}
                  onChange={e => setChangeMyPasswordForm({ ...changeMyPasswordForm, next: e.target.value })}
                  required
                  minLength={12}
                />
              </label>
              <label className="text-sm">
                <span className="text-gray-700">Confirm new password</span>
                <input
                  type="password"
                  className="input mt-1 w-full"
                  autoComplete="new-password"
                  value={changeMyPasswordForm.confirm}
                  onChange={e => setChangeMyPasswordForm({ ...changeMyPasswordForm, confirm: e.target.value })}
                  required
                  minLength={12}
                />
              </label>
            </div>
            <div>
              <button type="submit" className="btn-primary" title="Update your login password. Existing browser sessions stay valid until they expire; new sign-ins must use the new password.">
                Change password
              </button>
            </div>
          </form>
          <div className="section-panel">
            <h2 className="text-lg font-semibold text-gray-950">Two-Factor Authentication (TOTP)</h2>
            <p className="mt-1 text-sm text-gray-600">Protect your account with Google Authenticator, Authy, or any TOTP-compatible app.</p>
            {me?.totp_enabled ? (
              <div className="mt-3 space-y-3">
                <div className="flex items-center gap-2 text-sm"><Badge tone="green">enabled</Badge> TOTP is active on your account.</div>
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <input type="password" className="input" placeholder="Enter your current password to disable" value={totpDisablePassword} onChange={e => setTotpDisablePassword(e.target.value)} />
                  <button className="mini-danger" disabled={!totpDisablePassword} onClick={async () => {
                    try {
                      await totpApi.disable(totpDisablePassword);
                      showMessage('TOTP disabled.');
                      setTotpDisablePassword('');
                      load();
                    } catch (err) { showError(err); }
                  }}>Disable 2FA</button>
                </div>
              </div>
            ) : !totpEnrollData ? (
              <div className="mt-3">
                <button className="btn-primary" disabled={totpEnrolling} onClick={async () => {
                  setTotpEnrolling(true);
                  try {
                    const res = await totpApi.enroll();
                    setTotpEnrollData(res.data);
                  } catch (err) { showError(err); }
                  setTotpEnrolling(false);
                }}>Set up 2FA</button>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
                  <div className="font-medium">Scan this QR code with your authenticator app, or enter the secret manually.</div>
                  <div className="mt-2">
                    {totpEnrollData.qr_data_uri ? (
                      <img src={totpEnrollData.qr_data_uri} alt="TOTP QR code" className="rounded bg-white p-1" width={200} height={200} />
                    ) : (
                      <div className="text-xs text-blue-900">QR image unavailable — enter the secret below into your authenticator app manually.</div>
                    )}
                  </div>
                  <div className="mt-2 break-all font-mono text-xs">{totpEnrollData.secret}</div>
                </div>
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  <div className="font-medium">Backup codes — save these somewhere safe</div>
                  <div className="mt-2 grid grid-cols-4 gap-2 font-mono text-xs">
                    {totpEnrollData.backup_codes?.map(code => <div key={code} className="rounded bg-white px-2 py-1 text-center">{code}</div>)}
                  </div>
                  <div className="mt-2 text-xs">Each backup code can be used once if you lose access to your authenticator app.</div>
                  <label className="mt-3 flex items-start gap-2 text-xs font-medium">
                    <input type="checkbox" className="mt-0.5" checked={totpBackupSaved} onChange={e => setTotpBackupSaved(e.target.checked)} />
                    <span>I have saved these backup codes somewhere safe. I understand they are shown only once and cannot be retrieved later.</span>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input className="input w-40 text-center text-lg tracking-widest" maxLength={6} inputMode="numeric" placeholder="000000" value={totpVerifyCode} onChange={e => setTotpVerifyCode(e.target.value.replace(/\D/g, ''))} />
                  <button className="btn-primary" disabled={totpVerifyCode.length !== 6 || !totpBackupSaved} title={!totpBackupSaved ? 'Confirm you have saved your backup codes first' : undefined} onClick={async () => {
                    try {
                      await totpApi.verify(totpVerifyCode);
                      showMessage('TOTP enabled! Your account now requires a code at login.');
                      setTotpEnrollData(null);
                      setTotpVerifyCode('');
                      setTotpBackupSaved(false);
                      load();
                    } catch (err) { showError(err); }
                  }}>Verify and Enable</button>
                </div>
                {!totpBackupSaved && (
                  <div className="text-xs text-amber-700">Confirm you have saved your backup codes to continue.</div>
                )}
                <button type="button" className="btn-secondary" onClick={() => { setTotpEnrollData(null); setTotpVerifyCode(''); setTotpBackupSaved(false); }}>Cancel</button>
              </div>
            )}
          </div>
        </div>
      )}

      {admin && activeTab === 'general' && generalSettings && (
        <div className="space-y-4">
          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Server name</h2>
            <p className="text-sm text-gray-600">A friendly name for this server, shown in the dashboard&rsquo;s server selector instead of the IP. Leave blank to use the OS hostname.</p>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Display name" title="Shown as 'This Server' in the dashboard server dropdown." hint="Blank = OS hostname">
                <input className="input" value={serverNameInput || ''} onChange={e => { setServerNameInput(e.target.value); setServerNameSaved(false); }} placeholder={serverNameInput === null ? 'loading…' : 'e.g. ai01'} />
              </Field>
              <button onClick={saveServerName} disabled={savingServerName || serverNameInput === null} className="btn-primary inline-flex items-center gap-2">
                {savingServerName && <span className="spinner" aria-hidden="true"></span>}
                Save name
              </button>
              {serverNameSaved && <span className="pb-2 text-sm text-green-700">Saved — reload the dashboard to see it.</span>}
            </div>
          </div>
          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Ports</h2>
            <p className="text-sm text-gray-600">Change the host ports Stack Manager listens on. Port changes require a full <code className="rounded bg-gray-100 px-1">docker compose --env-file .env up -d</code> restart — the browser URL will change.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="HTTPS port (WEB_SSL_PORT)" title="Host port for HTTPS. Default 8993. Set to 443 for standard HTTPS." hint="Default: 8993">
                <input className="input" type="number" min="1" max="65535" value={generalForm.web_ssl_port || ''} onChange={e => setGeneralForm({ ...generalForm, web_ssl_port: e.target.value })} />
              </Field>
              <Field label="HTTP port (WEB_HTTP_PORT)" title="Host port for HTTP redirect and ACME challenges. Set to 80 for Let's Encrypt, 0 to disable." hint="Default: 8193. Set 0 to disable.">
                <input className="input" type="number" min="0" max="65535" value={generalForm.web_http_port || ''} onChange={e => setGeneralForm({ ...generalForm, web_http_port: e.target.value })} />
              </Field>
            </div>
          </div>

          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Cache and Refresh</h2>
            <p className="text-sm text-gray-600">Control how frequently the server re-discovers projects and how long cached data lives. Lower values show changes faster; higher values reduce Docker API load. Changes take effect on next server restart.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Cache TTL (seconds)" title="How long project/image/job reads stay in Redis before refresh." hint="Default: 15">
                <input className="input" type="number" min="1" value={generalForm.cache_ttl_seconds || ''} onChange={e => setGeneralForm({ ...generalForm, cache_ttl_seconds: e.target.value })} />
              </Field>
              <Field label="Metrics refresh (minutes)" title="Background interval for project cache warmup, stats snapshots, and metrics history." hint="Default: 15. Minimum: 15.">
                <input className="input" type="number" min="15" value={generalForm.metrics_refresh_minutes || ''} onChange={e => setGeneralForm({ ...generalForm, metrics_refresh_minutes: e.target.value })} />
              </Field>
              <Field label="Warm cache TTL (minutes)" title="Redis TTL for background-warmed project and image-source caches." hint="Default: 30">
                <input className="input" type="number" min="1" value={generalForm.warm_cache_ttl_minutes || ''} onChange={e => setGeneralForm({ ...generalForm, warm_cache_ttl_minutes: e.target.value })} />
              </Field>
            </div>
          </div>

          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Host URL</h2>
            <Field label="HOST_URL" title="The public URL printed in setup output and used in agent setup commands." hint="Use the host's IP or FQDN — e.g. https://10.0.0.5:8993 or https://stacks.example.com:8993">
              <input className="input" value={generalForm.host_url || ''} onChange={e => setGeneralForm({ ...generalForm, host_url: e.target.value })} placeholder="https://10.0.0.5:8993 or https://stacks.example.com:8993" />
            </Field>
            <p className="text-xs text-gray-500">Should be an IP address or hostname/FQDN that other machines can reach (agents phone home to this). Include the scheme and port.</p>
          </div>

          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Timezone</h2>
            <Field label="TZ" title="IANA timezone for the server. Affects schedule times, audit log timestamps, and backup filenames." hint="e.g. America/New_York, Europe/London, Asia/Tokyo, UTC">
              <input className="input" value={generalForm.tz || ''} onChange={e => setGeneralForm({ ...generalForm, tz: e.target.value })} placeholder="UTC" />
            </Field>
            <p className="text-xs text-gray-500">
              Use an IANA name like America/New_York, Europe/London, Asia/Tokyo, or UTC —{' '}
              <a href="https://en.wikipedia.org/wiki/List_of_tz_database_time_zones" target="_blank" rel="noreferrer" className="text-blue-700 underline">see the full list</a>.
            </p>
            {hostTz?.helper_installed && (
              <p className="text-xs text-gray-500">
                Host system clock: <span className="font-mono">{hostTz.tz || 'unknown'}</span>. Saving applies this timezone to the host (Debian/Ubuntu) via <span className="font-mono">timedatectl</span>.
              </p>
            )}
            {hostTz && hostTz.helper_installed === false && (
              <p className="text-xs text-amber-600">
                Host timezone helper not installed — the app timezone saves, but the host clock won't change until you run this once on the host:{' '}
                <code className="font-mono">sudo install -m 750 scripts/stack-manager-tz.sh /usr/local/sbin/stack-manager-tz</code>
              </p>
            )}
          </div>

          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Extra Docker Roots</h2>
            <p className="text-sm text-gray-600">Discover projects in additional directories beyond the primary <code className="rounded bg-gray-100 px-1">DOCKER_ROOT</code>. Comma-separated absolute paths. Each extra root must be bind-mounted into the server container via a <code className="rounded bg-gray-100 px-1">compose.override.yml</code> for the server to access it. New projects are always created in the primary root.</p>
            <Field label="EXTRA_DOCKER_ROOTS" title="Comma-separated list of additional directories to scan for compose projects." hint="e.g. /opt/stacks,/home/user/compose-projects">
              <input className="input" value={generalForm.extra_docker_roots || ''} onChange={e => setGeneralForm({ ...generalForm, extra_docker_roots: e.target.value })} placeholder="/opt/stacks,/home/user/compose-projects" />
            </Field>
          </div>

          <div className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Docker daemon directory</h2>
            <p className="text-sm text-gray-600">Where the host&rsquo;s <code className="rounded bg-gray-100 px-1">daemon.json</code> lives, used by the Docker Settings tab. Stored in the database; a change takes effect on the next restart.</p>
            <Field label="DOCKER_DAEMON_DIR" title="Host directory containing daemon.json." hint="Default: /etc/docker">
              <input className="input" value={generalForm.docker_daemon_dir || ''} onChange={e => setGeneralForm({ ...generalForm, docker_daemon_dir: e.target.value })} placeholder="/etc/docker" />
            </Field>
          </div>

          <div className="flex gap-2">
            <button className="btn-primary" onClick={saveGeneralSettings} title="Runtime settings (host URL, timezone, extra roots, metrics/cache intervals) save to the database; ports save to .env and need a restart.">Save settings</button>
            <button className="btn-secondary" onClick={loadGeneralSettings}>Reset</button>
          </div>

          <div className="section-panel space-y-3 border-amber-200 bg-amber-50">
            <h2 className="text-lg font-semibold text-amber-900">API Key</h2>
            <p className="text-sm text-amber-900">Generate a new API key. The old key stops working on the next server restart. Session-based browser logins are not affected.</p>
            <div className="flex items-center gap-2">
              <button className="mini-danger" onClick={rollAPIKey}>Roll API Key</button>
              {rolledAPIKey && (
                <div className="flex items-center gap-2">
                  <code className="rounded bg-white px-2 py-1 font-mono text-xs text-gray-800 break-all">{rolledAPIKey}</code>
                  <button className="mini-button" onClick={() => { navigator.clipboard?.writeText(rolledAPIKey); showMessage('Copied'); }}>Copy</button>
                </div>
              )}
            </div>
            {rolledAPIKey && <p className="text-xs text-amber-800">Save this key — it won’t be shown again. It’s active now; the previous key stopped working.</p>}
          </div>
        </div>
      )}

      {admin && activeTab === 'users' && (
        <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div className="section-panel">
            <h2 className="mb-3 text-lg font-semibold text-gray-950">Users</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="py-2">Username</th><th>Role</th><th>Created</th><th className="text-right">Actions</th></tr></thead>
                <tbody>
                  {userList.map(user => (
                    <tr key={user.username} className="border-b border-gray-100">
                      <td className="py-2 font-medium">{user.username}</td>
                      <td>{user.role}</td>
                      <td className="text-gray-500">{new Date(user.created_at).toLocaleString()}</td>
                      <td className="text-right"><button onClick={() => deleteUser(user.username)} className="mini-danger" title="Delete this user. The last admin cannot be deleted.">Delete</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="space-y-4">
            <form onSubmit={createUser} className="section-panel space-y-3">
              <h2 className="text-lg font-semibold text-gray-950">Add User</h2>
              <input className="input" placeholder="username" value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} required title="New dashboard username." />
              <input className="input" type="password" placeholder="password, 12+ chars" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required title="Use a strong password. Minimum length is enforced by the server." />
              <select className="input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} title="Admins can manage users and settings. Operators can manage projects.">
                <option value="operator">operator</option>
                <option value="admin">admin</option>
              </select>
              <button className="btn-primary w-full">Create User</button>
            </form>
            <form onSubmit={resetPassword} className="section-panel space-y-3">
              <h2 className="text-lg font-semibold text-gray-950">Reset Password</h2>
              <input className="input" placeholder="username" value={resetForm.username} onChange={e => setResetForm({ ...resetForm, username: e.target.value })} required title="Existing dashboard username to reset." />
              <input className="input" type="password" placeholder="new password, 12+ chars" value={resetForm.password} onChange={e => setResetForm({ ...resetForm, password: e.target.value })} required title="New password. Minimum length is enforced by the server." />
              <button className="btn-secondary w-full">Update Password</button>
            </form>
          </div>
        </div>
      )}

      {admin && activeTab === 'agents' && (
        <div className="space-y-4">
          <div className="space-y-4">
            <div className="section-panel">
              <h2 className="text-lg font-semibold text-gray-950">Agent Setup</h2>
              <div className="mt-3 flex flex-col gap-1">
                <label className="text-sm font-medium text-gray-700" htmlFor="controller-url">Controller URL <span className="font-normal text-gray-500">(IP or FQDN this controller is reachable at, used to fill the sample commands)</span></label>
                <input id="controller-url" className="input" value={controllerUrl} onChange={e => updateControllerUrl(e.target.value)} placeholder="https://10.10.10.93:8993" title="Base URL agents will call back to. Defaults to this browser tab's origin and is saved per browser." />
              </div>
              {(() => {
                const modes = [
                  { value: 'callback', label: 'Outbound check-in', appMode: 'agent-callback', hint: 'Agent phones home to this controller. No inbound port required on the agent host. Best behind NAT.' },
                  { value: 'inbound', label: 'Inbound listener', appMode: 'agent', hint: 'Agent opens a port and this controller calls it. Requires the agent to be reachable from this controller.' },
                  { value: 'both', label: 'Both (combined)', appMode: 'agent-both', hint: 'Runs the inbound listener and the outbound check-in in the same container. Good for hosts that are sometimes reachable.' },
                ];
                const active = modes.find(m => m.value === setupMode) || modes[0];
                const cmdPrepare = `git clone https://github.com/arphost-com/Stack-Manager.git stack-manager\ncd stack-manager\n./scripts/prepare-state.sh --agent --mode ${active.value} .env\n# Auto-generates AGENT_TOKEN and sets APP_MODE=${active.appMode}. Then edit .env:\n# set DOCKER_ROOT and AGENT_CONTROLLER_URL=${agentControllerHost}`;
                const cmdStart = `docker compose --env-file .env -f docker-compose.agent.yml up -d --build`;
                const cmdRegister = `grep -E '^(AGENT_NAME|AGENT_TOKEN|AGENT_PORT|DOCKER_ROOT|AGENT_CONTROLLER_URL)=' .env\n# Then in Settings > Agents, click Add Agent:\n#   Name  : value of AGENT_NAME\n#   Mode  : ${active.value === 'inbound' ? 'Inbound URL' : active.value === 'both' ? 'Inbound URL (or Outbound check-in)' : 'Outbound check-in'}\n#   URL   : ${active.value === 'callback' ? '(leave blank)' : 'https://<agent-host>:${AGENT_PORT}'}\n#   Token : value of AGENT_TOKEN`;
                const cards = [
                  { key: 'cmd-prepare', title: '1. Prepare agent state', body: cmdPrepare },
                  { key: 'cmd-start-' + active.value, title: `2. Start the agent container (${active.label})`, body: cmdStart },
                  { key: 'cmd-register-' + active.value, title: '3. Register below', body: cmdRegister },
                ];
                return (
                  <>
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                      <div className="text-sm font-medium text-gray-950">Agent mode</div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {modes.map(m => (
                          <button
                            key={m.value}
                            type="button"
                            onClick={() => updateSetupMode(m.value)}
                            className={setupMode === m.value ? 'btn-primary' : 'btn-secondary'}
                            title={m.hint}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                      <p className="mt-2 text-xs text-gray-600">{active.hint}</p>
                    </div>
                    <div className="mt-3 grid gap-3 text-sm text-gray-700 xl:grid-cols-3">
                      {cards.map(card => (
                        <div key={card.key} className="rounded-md border border-gray-200 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-medium text-gray-950">{card.title}</div>
                            <button type="button" onClick={() => copyToClipboard(card.key, card.body)} className="mini-button" title="Copy this snippet to the clipboard.">{copiedKey === card.key ? 'Copied' : 'Copy'}</button>
                          </div>
                          <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">{card.body}</pre>
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()}
              <p className="mt-3 text-sm text-gray-600">The agent runs as a container from <code className="rounded bg-gray-100 px-1">docker-compose.agent.yml</code>. Pick a mode above and the sample commands update to use the matching <code className="rounded bg-gray-100 px-1">APP_MODE</code>. The compose file mounts <code className="rounded bg-gray-100 px-1">DOCKER_ROOT</code> from the host so the agent sees the same paths projects use.</p>
            </div>
            <div className="section-panel">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-gray-950">Registered Agents</h2>
                <button type="button" className="btn-primary" onClick={() => { setAgentForm(emptyAgentForm); setAgentFormOpen(true); }} title="Open the agent editor.">Add Agent</button>
              </div>
              <div>
                <table className="w-full table-fixed text-left text-sm">
                  <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="w-[18%] py-2">Name</th><th className="w-[12%]">Mode</th><th className="w-[26%]">URL</th><th className="w-[12%]">Status</th><th className="w-[16%]">Last Seen</th><th className="w-[16%] text-right">Actions</th></tr></thead>
                  <tbody>
                    {agentList.map(agent => (
                      <tr key={agent.id} className="border-b border-gray-100 align-top">
                        <td className="py-2 pr-2 font-medium break-all">{agent.name}</td>
                        <td className="pr-2">{(() => {
                          const m = agent.mode || (agent.base_url ? 'inbound' : 'callback');
                          const label = m === 'callback' ? 'check-in' : m === 'peer' ? 'peer' : m === 'both' ? 'both' : 'inbound';
                          const tone = m === 'peer' ? 'violet' : m === 'callback' ? 'blue' : 'gray';
                          return <Badge tone={tone}>{label}</Badge>;
                        })()}</td>
                        <td className="pr-2 font-mono text-xs text-gray-600 break-all" title={agent.base_url}>{agent.base_url}</td>
                        <td className="pr-2"><Badge tone={agent.enabled ? 'green' : 'gray'}>{agent.enabled ? 'enabled' : 'disabled'}</Badge></td>
                        <td className="pr-2 text-xs text-gray-500 break-words">{formatDate(agent.last_seen)}</td>
                        <td className="space-x-1 text-right whitespace-nowrap">
                          <button onClick={() => editAgent(agent)} className="mini-button" title="Load this agent into the edit form. Leave token blank to keep the saved token.">Edit</button>
                          <button onClick={() => deleteAgent(agent)} className="mini-danger" title="Delete this agent and its schedules.">Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {agentList.length === 0 && <div className="py-6 text-sm text-gray-500">No agents registered.</div>}
              </div>
            </div>
          </div>
          <Modal open={agentFormOpen} onClose={closeAgentForm} title={agentForm.id ? 'Edit Agent' : 'Add Agent'}>
            <form onSubmit={saveAgent} className="space-y-3">
              <Field label="Name" title="Friendly unique name for the remote compose host. Saving an existing name updates it.">
                <input value={agentForm.name} onChange={e => setAgentForm({ ...agentForm, name: e.target.value })} className="input" placeholder="docker03" required />
              </Field>
              <Field label="Mode" title="Outbound check-in and Inbound URL are for lightweight agents. Peer controller is another full Stack Manager (its own UI) that this controller manages over its /api/v1 using that controller's API key.">
                <select value={agentForm.mode} onChange={e => setAgentForm({ ...agentForm, mode: e.target.value })} className="input">
                  <option value="callback">Outbound check-in (agent)</option>
                  <option value="inbound">Inbound URL (agent)</option>
                  <option value="both">Check-in + inbound URL (agent)</option>
                  <option value="peer">Peer controller (full UI)</option>
                </select>
              </Field>
              <Field label={agentForm.mode === 'peer' ? 'Controller URL' : 'Agent URL'} title={agentForm.mode === 'peer' ? "The peer controller's HTTPS URL, e.g. https://10.10.10.94:8993. Register this controller as a peer on that one too, so both dashboards see both servers." : 'Base URL for inbound agents only, for example http://docker03.example.com:8192. The inbound agent listener is plain HTTP. Leave blank for outbound check-in agents.'}>
                <input value={agentForm.base_url} onChange={e => setAgentForm({ ...agentForm, base_url: e.target.value })} className="input" placeholder={agentForm.mode === 'peer' ? 'https://10.10.10.94:8993' : 'http://host:8192'} required={agentForm.mode === 'inbound' || agentForm.mode === 'peer'} />
              </Field>
              <Field label={agentForm.mode === 'peer' ? 'API key' : 'Token'} title={agentForm.mode === 'peer' ? "The peer controller's API_KEY (Settings > General, or its .env). Sent as X-API-Key. Leave blank when editing to keep the saved key." : 'Bearer token used by the agent and controller. Leave blank when editing to keep the saved token.'}>
                <input type="password" value={agentForm.token} onChange={e => setAgentForm({ ...agentForm, token: e.target.value })} className="input" placeholder={agentForm.id ? 'leave blank to keep saved value' : (agentForm.mode === 'peer' ? "peer controller's API key" : 'agent token')} required={agentForm.mode === 'peer' && !agentForm.id} />
              </Field>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Disabled agents remain saved but scheduled actions will not run.">
                <input type="checkbox" checked={agentForm.enabled} onChange={e => setAgentForm({ ...agentForm, enabled: e.target.checked })} />
                Enabled
              </label>
              <div className="flex gap-2 pt-2">
                <button type="submit" className="btn-primary">Save Agent</button>
                <button type="button" onClick={closeAgentForm} className="btn-secondary">Cancel</button>
              </div>
            </form>
          </Modal>
        </div>
      )}

      {admin && activeTab === 'schedules' && (
        <div className="space-y-4">
          <div className="section-panel">
          <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-gray-950">Schedules</h2>
              <p className="text-sm text-gray-600">Schedule project actions or an explicitly acknowledged full Docker cleanup on one target host. Backup schedules are managed on the Backups page.</p>
            </div>
            <div className="flex items-end gap-2">
              <Field label="View server" title="Show schedules and run history for all servers, this controller, or one registered server.">
                <select
                  value={scheduleServerFilter}
                  onChange={e => {
                    const value = e.target.value;
                    setScheduleServerFilter(value);
                    if (value !== 'all' && value !== 'local') loadAgentProjects(value);
                  }}
                  className="input min-w-[190px]"
                >
                  <option value="all">All servers</option>
                  <option value="local">This server</option>
                  {agentList.map(agent => <option key={agent.id} value={String(agent.id)}>{agent.name}</option>)}
                </select>
              </Field>
              <Badge tone="blue">{visibleSchedules.length}{scheduleServerFilter === 'all' ? '' : ` of ${scheduleList.length}`} schedules</Badge>
            </div>
          </div>
          {scheduleActionResult && (
            <ScheduleActionResult result={scheduleActionResult} onDismiss={() => setScheduleActionResult(null)} />
          )}
          <form onSubmit={saveSchedule} className="mb-5 grid gap-3 lg:grid-cols-6">
            <Field label="Target host" title="Leave as this server for local projects, or select a registered agent.">
              <select value={scheduleForm.agent_id} onChange={e => selectScheduleAgent(e.target.value)} className="input">
                <option value="">This server</option>
                {agentList.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
            </Field>
            <Field label="Project" title={scheduleForm.action === 'prune-system-all' ? 'Full system prune targets the selected host, not one Compose project.' : 'Available projects from the selected server or agent.'}>
              <select required={scheduleForm.action !== 'prune-system-all'} disabled={scheduleForm.action === 'prune-system-all'} value={scheduleForm.action === 'prune-system-all' ? '(system)' : scheduleForm.project} onChange={e => setScheduleForm({ ...scheduleForm, project: e.target.value })} className="input">
                <option value="">Choose project</option>
                {scheduleForm.action === 'prune-system-all' && <option value="(system)">Entire Docker host</option>}
                {availableProjects.map(project => <option key={project.name} value={project.name}>{project.name}</option>)}
              </select>
            </Field>
            <Field label="Action" title="Check for updates is non-mutating. Full system prune permanently deletes all unused Docker resources, including volumes.">
              <select value={scheduleForm.action} onChange={e => setScheduleForm({ ...scheduleForm, action: e.target.value, project: e.target.value === 'prune-system-all' ? '(system)' : '', confirm_destructive: false })} className="input">
                {ACTIONS.map(action => <option key={action.key} value={action.key}>{action.label}</option>)}
              </select>
            </Field>
            <Field label="Cadence" title="How often the action runs. Times use the server timezone set under General > TZ, not UTC.">
              <select value={scheduleForm.cadence} onChange={e => setScheduleForm({ ...scheduleForm, cadence: e.target.value })} className="input">
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="interval">Every N minutes</option>
              </select>
            </Field>
            {scheduleForm.cadence !== 'interval' && (
              <Field label="Time (server timezone)" title="Hour and minute, in the server's configured timezone (Settings > General > Timezone), when the action fires.">
                <input type="time" value={scheduleForm.time_of_day} onChange={e => setScheduleForm({ ...scheduleForm, time_of_day: e.target.value })} className="input" />
              </Field>
            )}
            {scheduleForm.cadence === 'weekly' && (
              <Field label="Day of week" title="Which weekday.">
                <select value={scheduleForm.day_of_week} onChange={e => setScheduleForm({ ...scheduleForm, day_of_week: Number(e.target.value) })} className="input">
                  {WEEKDAYS.map((day, idx) => <option key={idx} value={idx}>{day}</option>)}
                </select>
              </Field>
            )}
            {scheduleForm.cadence === 'monthly' && (
              <Field label="Day of month" title="1–31. Months with fewer days run on the last day (e.g. Feb 28).">
                <input type="number" min="1" max="31" value={scheduleForm.day_of_month} onChange={e => setScheduleForm({ ...scheduleForm, day_of_month: Number(e.target.value) })} className="input" />
              </Field>
            )}
            {scheduleForm.cadence === 'interval' && (
              <Field label="Every minutes" title="Minimum 5 minutes.">
                <input type="number" min="5" value={scheduleForm.interval_minutes} onChange={e => setScheduleForm({ ...scheduleForm, interval_minutes: Number(e.target.value) })} className="input" />
              </Field>
            )}
            <Field label="Timeout (seconds, 0 = none)" title="Seconds before the pull or update command is stopped. 0 means no limit. Multi-gigabyte images can need 1800 or more.">
              <input type="number" min="0" value={scheduleForm.timeout_seconds} onChange={e => setScheduleForm({ ...scheduleForm, timeout_seconds: Number(e.target.value) })} className="input" />
            </Field>
            <div className="flex items-end gap-2">
              <label className="mb-2 flex items-center gap-2 text-sm text-gray-700" title="Disable to keep the schedule saved without running it.">
                <input type="checkbox" checked={scheduleForm.enabled} onChange={e => setScheduleForm({ ...scheduleForm, enabled: e.target.checked })} />
                Enabled
              </label>
              <button type="submit" disabled={scheduleForm.action === 'prune-system-all' && !scheduleForm.confirm_destructive} className="btn-primary">{scheduleForm.id ? 'Update' : 'Add'}</button>
            </div>
            {scheduleForm.action === 'prune-system-all' && (
              <label className="lg:col-span-6 flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" title="Required acknowledgement for scheduled destructive cleanup.">
                <input type="checkbox" className="mt-0.5" checked={scheduleForm.confirm_destructive} onChange={e => setScheduleForm({ ...scheduleForm, confirm_destructive: e.target.checked })} />
                <span><strong>Required:</strong> I understand this schedule runs <code>docker system prune --all --volumes -f</code> without prompting. It permanently deletes stopped containers, unused images and networks, build cache, and unused volumes—including data volumes belonging to stopped stacks. There is no automatic rollback.</span>
              </label>
            )}
            <div className="lg:col-span-6 text-sm text-gray-600">Manage single-project, all-project, and scheduled backups on the <Link to="/backups" className="text-blue-700 underline">Backups page</Link>.</div>
          </form>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[840px] text-left text-sm">
              <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="py-2">Target</th><th>Action</th><th>Cadence</th><th>Next</th><th>Last</th><th className="text-right">Tools</th></tr></thead>
              <tbody>
                {visibleSchedules.map(schedule => (
                  <tr key={schedule.id} className="border-b border-gray-100">
                    <td className="py-2"><div className="font-medium">{schedule.project}</div><div className="text-xs text-gray-500">{schedule.agent_name || 'This server'}</div></td>
                    <td><Badge tone={schedule.enabled ? 'green' : 'gray'}>{schedule.action}</Badge></td>
                    <td>{formatCadence(schedule)}</td>
                    <td className="text-xs text-gray-500">{formatDate(schedule.next_run_at)}</td>
                    <td className="text-xs text-gray-500">{schedule.last_status || 'never'} {schedule.last_job_id ? `- ${schedule.last_job_id}` : ''}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <button
                          title="Run this schedule now and show its live command output."
                          onClick={() => runSchedule(schedule)}
                          disabled={scheduleActionResult?.scheduleID === schedule.id && scheduleActionResult.status === 'running'}
                          className="mini-button"
                        >
                          {scheduleActionResult?.scheduleID === schedule.id && scheduleActionResult.status === 'running' ? 'Running…' : 'Run'}
                        </button>
                        <button title="Load this schedule into the edit form." onClick={() => editSchedule(schedule)} className="mini-button">Edit</button>
                        <button title="Delete this schedule." onClick={() => deleteSchedule(schedule)} className="mini-danger">Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleSchedules.length === 0 && <div className="py-6 text-sm text-gray-500">No schedules configured for the selected server.</div>}
          </div>
          </div>
          <div className="section-panel">
          <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div>
              <h3 className="text-base font-semibold text-gray-950">Scheduled Run History</h3>
              <p className="text-sm text-gray-600">Recent scheduler attempts and their final Docker output. These runs are also retained in the Activity Log.</p>
            </div>
            <button type="button" className="btn-secondary" title="Reload scheduled run history." onClick={load}>Refresh</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                  <th className="py-2">Started</th>
                  <th>Target</th>
                  <th>Action</th>
                  <th>Status</th>
                  <th>Duration</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {visibleScheduleRuns.map(run => (
                  <tr key={run.id} className="border-b border-gray-100 align-top">
                    <td className="py-2 text-xs text-gray-500">{formatDate(run.started_at)}</td>
                    <td>
                      <div className="font-medium text-gray-900">{run.project}</div>
                      <div className="text-xs text-gray-500">{run.agent_name || 'This server'}</div>
                    </td>
                    <td><Badge tone="blue">{run.action}</Badge></td>
                    <td><Badge tone={scheduleRunTone(run.status)}>{run.status || 'unknown'}</Badge></td>
                    <td className="text-xs text-gray-500">{run.duration || (run.ended_at ? 'completed' : '—')}</td>
                    <td className="max-w-md">
                      {(run.error || run.output) ? (
                        <details>
                          <summary className="cursor-pointer text-xs font-medium text-blue-700" title="Show the scheduler error and Docker command output.">
                            {run.error ? 'Error details' : 'Command output'}
                          </summary>
                          {run.error && <div className="mt-2 whitespace-pre-wrap rounded bg-red-50 p-2 text-xs text-red-800">{run.error}</div>}
                          {run.output && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-100">{run.output}</pre>}
                        </details>
                      ) : (
                        <span className="text-xs text-gray-400">{run.job_id || 'No output'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleScheduleRuns.length === 0 && <div className="py-6 text-sm text-gray-500">No scheduled runs have been recorded for the selected server.</div>}
          </div>
          </div>
        </div>
      )}

      {admin && activeTab === 'registries' && (
        <div className="space-y-4">
          <div className="section-panel space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-950">Saved logins</h2>
              <button type="button" onClick={loadSavedRegistries} className="btn-secondary" title="Reload saved logins from the Docker config on disk.">Reload</button>
            </div>
            <p className="text-sm text-gray-600">Passwords never leave the host. Docker Hub requires your <strong>username</strong>, not your email — email logins silently fail even though Docker Hub says "login succeeded".</p>
            {savedRegistries.length === 0 ? (
              <div className="rounded-md border border-gray-100 bg-gray-50 p-3 text-sm text-gray-500">No saved Docker logins. Use the forms below to log in.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-sm">
                  <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="py-2">Registry</th><th>Username</th><th>Password</th><th>Config</th><th className="text-right">Actions</th></tr></thead>
                  <tbody>
                    {savedRegistries.map(login => {
                      const looksLikeEmail = login.username.includes('@');
                      const isDockerHub = login.registry === 'https://index.docker.io/v1/';
                      return (
                        <tr key={login.registry} className="border-b border-gray-100">
                          <td className="py-2 font-medium">{login.display}</td>
                          <td className="font-mono text-xs" title={looksLikeEmail && isDockerHub ? 'Docker Hub does not accept email logins — this login silently fails on pulls. Delete it and re-login with your username.' : login.username}>
                            {login.masked_user || '(none)'}
                            {looksLikeEmail && isDockerHub && <Badge tone="red">email won't work</Badge>}
                          </td>
                          <td className="font-mono text-xs text-gray-400">{'*'.repeat(12)}</td>
                          <td className="font-mono text-[11px] text-gray-500" title={login.stored_in}>{(login.stored_in || '').split('/').slice(-2).join('/')}</td>
                          <td className="space-x-2 text-right">
                            <button title={isDockerHub ? 'Load into the Docker Hub form to update the password/token.' : 'Load this login into the private registry form.'} onClick={() => editSavedRegistry(login)} className="mini-button">Edit</button>
                            <button title={`Remove this saved login. Runs \`docker logout ${login.display}\`.`} onClick={() => deleteSavedRegistry(login)} className="mini-danger">Delete</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <form onSubmit={loginDockerHub} className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Docker Hub Account</h2>
            <p className="text-sm text-gray-600">Authenticated Docker Hub pulls raise this host's rate limit from 100 to 200 pulls per 6 hours and are required for private Docker Hub repos. Use a Docker Hub personal access token when possible.</p>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Docker Hub username" title="Docker Hub account username.">
                <input required autoComplete="username" value={dockerHubForm.username} onChange={e => setDockerHubForm({ ...dockerHubForm, username: e.target.value })} className="input" placeholder="dockerhub-username" />
              </Field>
              <Field label="Password or access token" title="Sent to docker login via password-stdin. Not stored by the web app after submission. Prefer a Docker Hub PAT over an account password.">
                <input required type="password" autoComplete="new-password" value={dockerHubForm.password} onChange={e => setDockerHubForm({ ...dockerHubForm, password: e.target.value })} className="input" />
              </Field>
            </div>
            <button type="submit" className="btn-primary">Login to Docker Hub</button>
          </form>

          <form onSubmit={loginRegistry} className="section-panel space-y-3">
            <h2 className="text-lg font-semibold text-gray-950">Private Registry Login</h2>
            <p className="text-sm text-gray-600">Login Docker to a non-Docker-Hub registry such as GitLab, GHCR, or a self-hosted registry.</p>
            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Registry" title="Docker registry host only, such as registry.gitlab.com. Leave blank for Docker Hub — but prefer the Docker Hub Account panel above for Docker Hub logins.">
                <input required value={registryForm.registry} onChange={e => setRegistryForm({ ...registryForm, registry: e.target.value })} className="input" placeholder="registry.gitlab.com" />
              </Field>
              <Field label="Username" title="Registry username or deploy token username.">
                <input required value={registryForm.username} onChange={e => setRegistryForm({ ...registryForm, username: e.target.value })} className="input" />
              </Field>
              <Field label="Token or password" title="Sent to docker login via password-stdin. It is not stored by the web app after submission.">
                <input required type="password" value={registryForm.password} onChange={e => setRegistryForm({ ...registryForm, password: e.target.value })} className="input" />
              </Field>
            </div>
            <button type="submit" className="btn-primary">Login Registry</button>
          </form>
        </div>
      )}

      {admin && activeTab === 'docker' && (
        <form onSubmit={saveDockerSettings} className="space-y-4">
          <div className="section-panel">
            <div className="mb-4 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-950">Docker Settings</h2>
                <p className="text-sm text-gray-600">Edit the host Docker daemon configuration. Saves write `daemon.json`; Docker must be restarted on the host before settings apply.</p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={loadDockerSettings} className="btn-secondary" title="Reload /etc/docker/daemon.json from the Docker host.">Reload</button>
                <button type="button" className="mini-danger" title="Restart Docker on this host. Running containers may briefly stop." onClick={restartDocker}>Restart Docker</button>
              </div>
            </div>

            {dockerStatus?.warnings?.length > 0 && (
              <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                {dockerStatus.warnings.map(warning => <div key={warning}>{warning}</div>)}
              </div>
            )}

            {dockerStatus?.network_change && (
              <div className="mb-4 rounded-md border-2 border-red-300 bg-red-50 p-4 text-sm text-red-900">
                <div className="mb-2 flex items-center gap-2 font-semibold">
                  <span>⚠</span>
                  <span>Network fields changed — full teardown required</span>
                </div>
                <p className="mb-3">
                  You changed <code className="rounded bg-red-100 px-1 py-0.5 font-mono text-xs">{(dockerStatus.network_fields || []).join(', ')}</code>. A plain <code className="rounded bg-red-100 px-1 py-0.5 font-mono text-xs">systemctl restart docker</code> reloads these values into the daemon but existing bridges and iptables rules keep the OLD settings until every container and every user network is torn down. Run these commands as root on the host in order:
                </p>
                <pre className="mb-3 max-h-64 overflow-auto rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">
                  {(dockerStatus.teardown_guide || []).join('\n')}
                </pre>
                <p className="text-xs text-red-800">
                  Volumes and images are preserved. Only containers, custom bridge networks, and iptables rules get rebuilt. Once you finish the host network changes, <Link to="/" className="font-medium underline">open the dashboard</Link> and start each affected stack to reattach its volumes.
                </p>
                <div className="mt-3">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => navigator.clipboard?.writeText((dockerStatus.teardown_guide || []).join('\n'))}
                    title="Copy the full teardown sequence to the clipboard."
                  >
                    Copy commands
                  </button>
                </div>
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold uppercase text-gray-500">Runtime</h3>
                <label className="block text-sm text-gray-700" title="Zero-downtime daemon restart: containers keep running while dockerd is restarted (e.g. Docker upgrade or daemon.json edit). Off means every restart stops all containers until they come back up. Does not affect host reboots.">
                  <span className="flex items-center gap-2">
                    <input type="checkbox" checked={dockerForm.live_restore} onChange={e => setDockerForm({ ...dockerForm, live_restore: e.target.checked })} />
                    Live restore
                  </span>
                  <span className="mt-1 block text-xs text-gray-500">Keeps containers running when the Docker daemon restarts (e.g. after upgrade or daemon.json edit). Doesn't apply to host reboots.</span>
                </label>
                <label className="block text-sm text-gray-700" title="Give containers IPv6 addresses in addition to IPv4. You almost always also need a routed IPv6 subnet in Fixed CIDR v6 for this to be useful.">
                  <span className="flex items-center gap-2">
                    <input type="checkbox" checked={dockerForm.ipv6} onChange={e => setDockerForm({ ...dockerForm, ipv6: e.target.checked })} />
                    Enable IPv6
                  </span>
                  <span className="mt-1 block text-xs text-gray-500">Gives containers IPv6 addresses. Also needs a routed IPv6 subnet in Fixed CIDR v6 below.</span>
                </label>
                <Field label="Fixed CIDR v6" title="IPv6 subnet Docker carves container addresses from, e.g. fd00:dead:beef::/48. Leave blank unless your host has real IPv6 connectivity.">
                  <input className="input" value={dockerForm.fixed_cidr_v6} onChange={e => setDockerForm({ ...dockerForm, fixed_cidr_v6: e.target.value })} placeholder="fd00:dead:beef::/48" />
                </Field>
                <Field label="Docker0 bridge IP (bip)" title="Explicitly assigns the default docker0 bridge an IP and subnet, taking docker0 out of default-address-pools reconciliation. Prevents 'all predefined address pools have been fully subnetted' when using tight pool slicing. Pick something outside the default-address-pools range below." hint="Example: 172.30.0.1/24 or 192.168.100.1/24. Leave blank to let Docker pick.">
                  <input className="input" value={dockerForm.bip} onChange={e => setDockerForm({ ...dockerForm, bip: e.target.value })} placeholder="172.30.0.1/24" />
                </Field>
                <Field label="Default address pools" title="Which IPv4 ranges Docker uses when it auto-creates bridge networks (each compose stack usually gets one). Set this to steer Docker away from ranges your VPN or LAN already uses. Simple form: one CIDR per line = one network of that size. Advanced form: base,size = carve many subnets of /size out of the /base pool." hint="Simple: 172.31.0.0/24 = one /24 network. Advanced: 172.31.0.0/18,26 = up to 256 /26 subnets from within the /18. Use whichever is easier. Set the Docker0 bridge IP (bip) above to a different subnet or dockerd may refuse to start.">
                  <textarea className="textarea h-24 font-mono" value={dockerForm.default_address_pools} onChange={e => setDockerForm({ ...dockerForm, default_address_pools: e.target.value })} placeholder="172.31.0.0/24&#10;172.30.0.0/16,24" />
                </Field>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold uppercase text-gray-500">Logging</h3>
                <Field label="Log driver" title="How Docker stores stdout/stderr from new containers. json-file (default) writes JSON files on disk — safest and most compatible. local writes smaller binary files with built-in rotation. journald ships logs to systemd's journal.">
                  <select className="input" value={dockerForm.log_driver} onChange={e => setDockerForm({ ...dockerForm, log_driver: e.target.value })}>
                    <option value="json-file">json-file</option>
                    <option value="local">local</option>
                    <option value="journald">journald</option>
                  </select>
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Max log size" title="Maximum size per log file for json-file/local logging, such as 10m, 50m, or 1g.">
                    <input className="input" value={dockerForm.log_max_size} onChange={e => setDockerForm({ ...dockerForm, log_max_size: e.target.value })} />
                  </Field>
                  <Field label="Max log files" title="How many rotated log files Docker keeps per container.">
                    <input className="input" value={dockerForm.log_max_file} onChange={e => setDockerForm({ ...dockerForm, log_max_file: e.target.value })} />
                  </Field>
                </div>
                <Field label="DNS servers" title="One DNS server per line. These become Docker daemon defaults for new containers." hint="One IP per line. Applied to new containers only; existing containers keep their current resolvers.">
                  <textarea className="textarea h-20 font-mono" value={dockerForm.dns} onChange={e => setDockerForm({ ...dockerForm, dns: e.target.value })} placeholder="1.1.1.1&#10;8.8.8.8" />
                </Field>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold uppercase text-gray-500">Registries</h3>
                <Field label="Registry mirrors" title="One mirror URL per line. Mirrors can reduce Docker Hub rate limits and speed up pulls. Use trusted HTTPS mirrors." hint="One HTTPS URL per line. Useful for Docker Hub caching mirrors when rate limits are a concern.">
                  <textarea className="textarea h-24 font-mono" value={dockerForm.registry_mirrors} onChange={e => setDockerForm({ ...dockerForm, registry_mirrors: e.target.value })} placeholder="https://mirror.example.com" />
                </Field>
                <Field label="Insecure registries" title="One host[:port] or CIDR per line. Docker skips TLS verification for these registries. Use only on trusted private networks." hint="One host[:port] or CIDR per line. Only for trusted internal registries.">
                  <textarea className="textarea h-24 font-mono" value={dockerForm.insecure_registries} onChange={e => setDockerForm({ ...dockerForm, insecure_registries: e.target.value })} placeholder="registry.local:5000" />
                </Field>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold uppercase text-gray-500">Remote API</h3>
                <label className="flex items-center gap-2 text-sm text-gray-700" title="Adds a tcp:// host entry to Docker daemon.json. This can expose root-equivalent Docker API access; bind to VPN/private IP and require firewall/TLS controls.">
                  <input type="checkbox" checked={dockerForm.expose_tcp} onChange={e => setDockerForm({ ...dockerForm, expose_tcp: e.target.checked })} />
                  Expose Docker TCP API
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Bind address" title="IP address Docker should listen on for the TCP API. 127.0.0.1 is safest; 0.0.0.0 exposes it on every interface.">
                    <input className="input" value={dockerForm.tcp_bind} onChange={e => setDockerForm({ ...dockerForm, tcp_bind: e.target.value })} />
                  </Field>
                  <Field label="TCP port" title="2376 is normally used with TLS. Avoid unauthenticated 2375 except on isolated networks.">
                    <input className="input" value={dockerForm.tcp_port} onChange={e => setDockerForm({ ...dockerForm, tcp_port: e.target.value })} />
                  </Field>
                </div>
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900" title="Anyone who can reach an unauthenticated Docker TCP API can control containers, mount host files, and effectively root the host.">
                  Remote Docker socket access is root-equivalent. Prefer SSH access, VPN-only binding, firewall allowlists, and TLS on port 2376.
                </div>
              </div>
            </div>
          </div>

          <div className="section-panel space-y-3">
            <div>
              <h3 className="text-sm font-semibold uppercase text-gray-500">Advanced daemon.json</h3>
              <p className="text-sm text-gray-600">This JSON is merged with the structured fields above on save. Keep valid Docker daemon JSON.</p>
            </div>
            <textarea className="textarea h-80 font-mono" value={dockerRaw} onChange={e => setDockerRaw(e.target.value)} title="Raw daemon.json. Invalid JSON is rejected before saving." />
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="btn-primary" title="Validate and save daemon.json on the Docker host.">Save Docker Settings</button>
              {dockerStatus?.restart_required && !dockerStatus.network_change && (
                <button type="button" className="mini-danger" onClick={restartDocker} title="Restart Docker and apply the saved daemon settings. Running containers may briefly stop.">
                  Restart Docker to apply
                </button>
              )}
              {dockerStatus?.backup && <span className="text-xs text-gray-500">Backup: {dockerStatus.backup}</span>}
            </div>
          </div>
        </form>
      )}

      {admin && activeTab === 'gpu' && (
        <div className="space-y-4">
          <div className="section-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-gray-950">NVIDIA GPU</h2>
              <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700" title="Every action in this panel runs on this host, the controller you are signed in to.">host={gpuHostName || '…'}</span>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              Detect the host GPU and run a real passthrough test. The test launches a throwaway
              <code className="mx-1 rounded bg-gray-100 px-1">--gpus all</code> container running <code className="rounded bg-gray-100 px-1">nvidia-smi</code>,
              which proves the full chain (driver + nvidia-container-toolkit + Docker runtime) works — not just that the runtime is registered.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div className="rounded-md border border-gray-200 px-3 py-2 text-sm">
                <span className="text-gray-500">Detected: </span>
                {gpuInfo?.available
                  ? <span className="font-medium text-green-700">{gpuInfo.gpu_name || 'NVIDIA GPU'}{gpuInfo.driver ? ` · driver ${gpuInfo.driver}` : ''} · runtime {gpuInfo.runtime || 'nvidia'}</span>
                  : <span className="font-medium text-gray-500">no NVIDIA runtime detected</span>}
              </div>
              <button onClick={runGpuTest} disabled={gpuTesting} className="btn-primary inline-flex items-center gap-2">
                {gpuTesting && <span className="spinner" aria-hidden="true"></span>}
                {gpuTesting ? 'Running test container…' : 'Run GPU test'}
              </button>
            </div>
            <p className="mt-2 text-xs text-gray-400">First run pulls the CUDA base image and can take a minute.</p>
            {gpuTest && (
              <div className="mt-4">
                <div className={`mb-2 inline-flex items-center gap-2 rounded px-2 py-0.5 text-sm font-medium ${gpuTest.success ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                  {gpuTest.success ? 'GPU passthrough works' : 'GPU test failed'}
                  {gpuTest.image && <span className="font-mono text-xs opacity-70">{gpuTest.image}</span>}
                </div>
                {gpuTest.error && <div className="mb-2 text-sm text-red-700">{gpuTest.error}</div>}
                {gpuTest.output && (
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-3 text-xs text-gray-100">{gpuTest.output}</pre>
                )}
              </div>
            )}
          </div>
          <div className="section-panel space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-950">Install GPU support (host)</h3>
              <button onClick={refreshGpuSetup} className="btn-secondary text-xs">Refresh</button>
            </div>
            <p className="text-sm text-gray-600">One-click install of the NVIDIA driver + container toolkit on this host (Debian &amp; Ubuntu) and configure Docker&rsquo;s GPU runtime. A reboot is required afterward to load the driver.</p>
            {gpuSetup && gpuSetup.helper_installed === false ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <div className="font-medium">One-time host setup needed</div>
                <p className="mt-1">Install the helper on the host once (over SSH), then this panel activates:</p>
                <pre className="mt-2 overflow-auto rounded bg-gray-950 p-2 text-xs text-gray-100">{gpuSetup.helper_hint || 'sudo install -m 750 scripts/stack-manager-gpu.sh /usr/local/sbin/stack-manager-gpu'}</pre>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 text-xs">
                  {gpuSetup && ['os', 'driver', 'toolkit', 'runtime', 'secureboot', 'module'].map(k => gpuSetup[k] && (
                    <span key={k} className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-gray-700">{k}={String(gpuSetup[k])}</span>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button onClick={runGpuInstall} disabled={!!gpuBusy || (Array.isArray(gpuSetup?.gpus) && gpuSetup.gpus.length === 0)} title={Array.isArray(gpuSetup?.gpus) && gpuSetup.gpus.length === 0 ? 'No NVIDIA GPU was found on this host, so there is nothing to install for.' : 'Install the NVIDIA driver and container toolkit on this host.'} className="btn-primary inline-flex items-center gap-2">
                    {gpuBusy === 'install' && <span className="spinner" aria-hidden="true"></span>}
                    Install GPU support
                  </button>
                  <button onClick={runGpuReboot} disabled={!!gpuBusy} className="btn-secondary inline-flex items-center gap-2">
                    {gpuBusy === 'reboot' && <span className="spinner" aria-hidden="true"></span>}
                    Reboot host
                  </button>
                  <button onClick={runGpuUninstall} disabled={!!gpuBusy} className="btn-danger inline-flex items-center gap-2">
                    {gpuBusy === 'uninstall' && <span className="spinner" aria-hidden="true"></span>}
                    Uninstall
                  </button>
                </div>
                {gpuSetup?.secureboot === 'enabled' && gpuSetup?.module !== 'loaded' && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <div className="font-medium">Secure Boot is on — one console step required</div>
                    <p className="mt-1">The NVIDIA module is signed with a machine-owner key that must be enrolled at the <span className="font-medium">host/VM console</span> (Secure Boot won&rsquo;t let this happen over the network). Reboot, then at the blue &ldquo;Perform MOK Management&rdquo; screen press a key to stop the countdown, choose <span className="font-medium">Enroll MOK → Continue → Yes</span>, and enter the password <code className="rounded bg-white px-1">nvidia</code>.{gpuSetup?.mok === 'pending-enroll' && <span className="font-medium"> An enrollment is already staged.</span>}</p>
                  </div>
                )}
                {gpuBusy === 'install' && <p className="text-xs text-gray-500">Installing — this pulls large packages and can take several minutes.</p>}
                {gpuSetupResult && (
                  <div>
                    <div className={`mb-1 text-sm font-medium ${gpuSetupResult.success ? 'text-green-700' : 'text-red-700'}`}>{gpuSetupResult.success ? 'Done' : 'Failed'}{gpuSetupResult.error ? `: ${gpuSetupResult.error}` : ''}</div>
                    {gpuSetupResult.output && <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-100">{gpuSetupResult.output}</pre>}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="section-panel">
            <h3 className="text-sm font-semibold text-gray-950">Using the GPU in stacks</h3>
            <p className="mt-1 text-sm text-gray-600">
              When you open an AI stack template from the Stack Catalog and a GPU is detected, the
              <span className="mx-1 font-medium">Add GPU passthrough</span> checkbox injects the compose
              <code className="mx-1 rounded bg-gray-100 px-1">deploy.resources.reservations.devices</code> block for you. Toggle it off to run CPU-only.
            </p>
          </div>
        </div>
      )}

      {admin && activeTab === 'os' && (
        <div className="space-y-4">
          <div className="section-panel space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-950">Base OS updates</h2>
              <button onClick={() => runOsCheck()} disabled={!!osBusy} className="btn-secondary inline-flex items-center gap-2 text-xs">{osBusy === 'check' && <span className="spinner" aria-hidden="true"></span>}Check</button>
            </div>
            <p className="text-sm text-gray-600">Manage this host&rsquo;s base OS packages (apt) on Debian &amp; Ubuntu. Admin only. These run as root on the host.</p>
            {osStatus && osStatus.helper_installed === false ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <div className="font-medium">One-time host setup needed</div>
                <p className="mt-1">Install the helper on the host once (over SSH), then this panel activates:</p>
                <pre className="mt-2 overflow-auto rounded bg-gray-950 p-2 text-xs text-gray-100">{osStatus.helper_hint || 'sudo install -m 750 scripts/stack-manager-os.sh /usr/local/sbin/stack-manager-os'}</pre>
              </div>
            ) : (
              <>
                {osStatus?.output && (
                  <div>
                    <div className="mb-1 text-sm font-medium text-gray-700">Upgradable packages</div>
                    <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-100">{osStatus.output}</pre>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button onClick={runOsUpgrade} disabled={!!osBusy} className="btn-primary inline-flex items-center gap-2">{osBusy === 'upgrade' && <span className="spinner" aria-hidden="true"></span>}Run full upgrade</button>
                  <button onClick={runOsAutoremove} disabled={!!osBusy} className="btn-secondary inline-flex items-center gap-2">{osBusy === 'autoremove' && <span className="spinner" aria-hidden="true"></span>}Autoremove</button>
                </div>
                {osBusy === 'upgrade' && <p className="text-xs text-gray-500">Upgrading — apt dist-upgrade can take several minutes.</p>}
              </>
            )}
          </div>
          {osStatus?.helper_installed !== false && (
            <div className="section-panel space-y-3">
              <h3 className="text-sm font-semibold text-gray-950">Search &amp; install a package</h3>
              <div className="flex flex-wrap items-end gap-2">
                <input className="input min-w-[200px] flex-1" value={osSearchTerm} onChange={e => setOsSearchTerm(e.target.value)} placeholder="search term, e.g. htop" onKeyDown={e => e.key === 'Enter' && runOsSearch()} />
                <button onClick={runOsSearch} disabled={!!osBusy} className="btn-secondary inline-flex items-center gap-2">{osBusy === 'search' && <span className="spinner" aria-hidden="true"></span>}Search</button>
              </div>
              {osSearchOut?.output && <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-100">{osSearchOut.output}</pre>}
              {osSearchOut?.error && <div className="text-sm text-red-700">{osSearchOut.error}</div>}
              <div className="flex flex-wrap items-end gap-2">
                <input className="input min-w-[200px] flex-1" value={osInstallPkg} onChange={e => setOsInstallPkg(e.target.value)} placeholder="package name, e.g. htop" />
                <button onClick={runOsInstall} disabled={!!osBusy} className="btn-primary inline-flex items-center gap-2">{osBusy === 'install' && <span className="spinner" aria-hidden="true"></span>}Install</button>
              </div>
            </div>
          )}
          {osResult && (
            <div className="section-panel">
			  <div className={`mb-1 text-sm font-medium ${osResult.state === 'queued' || osResult.state === 'running' ? 'text-blue-700' : osResult.success ? 'text-green-700' : 'text-red-700'}`}>
				{osResult.state === 'queued' || osResult.state === 'running' ? 'Running' : osResult.success ? 'Done' : 'Failed'}
				{osResult.exit_code && !osResult.success ? ` (exit ${osResult.exit_code})` : ''}
				{osResult.error ? `: ${osResult.error}` : ''}
			  </div>
              {osResult.output && <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-100">{osResult.output}</pre>}
            </div>
          )}
        </div>
      )}

      {admin && activeTab === 'update' && (
        <div className="space-y-4">
          <div className="section-panel space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-950">Update Stack Manager</h2>
              <button onClick={runUpdateCheck} disabled={!!updateBusy} className="btn-secondary inline-flex items-center gap-2 text-xs">{updateBusy === 'check' && <span className="spinner" aria-hidden="true"></span>}Check</button>
            </div>
            <p className="text-sm text-gray-600">Pull the latest Stack Manager code and rebuild this controller&rsquo;s stack. The rebuild runs detached on the host and survives the restart.</p>
            {updateInfo && updateInfo.helper_installed === false ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <div className="font-medium">One-time host setup needed</div>
                <p className="mt-1">Install the helper on the host once (over SSH), then this panel activates:</p>
                <pre className="mt-2 overflow-auto rounded bg-gray-950 p-2 text-xs text-gray-100">{updateInfo.helper_hint || 'sudo install -m 750 scripts/stack-manager-update.sh /usr/local/sbin/stack-manager-update'}</pre>
              </div>
            ) : updateInfo && (updateInfo.vcs === 'none' || updateInfo.vcs === 'ci') ? (
              <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
                <div className="font-medium">{updateInfo.vcs === 'ci' ? 'This host is updated by GitLab CI' : 'This host isn\u2019t a git checkout'}</div>
                <p className="mt-1">{updateInfo.note || 'The deploy tree here was created by CI/rsync, not git, so in-place self-update isn’t available. Update this host through its pipeline / deploy process.'}</p>
                {updateInfo.dir && <div className="mt-2 font-mono text-xs text-blue-700">dir={updateInfo.dir}</div>}
              </div>
            ) : (
              <>
                {updateInfo?.error && <div className="text-sm text-red-700">{updateInfo.error}</div>}
                {updateInfo && !updateInfo.error && (
                  <div className="flex flex-wrap gap-2 text-xs">
                    {updateInfo.branch && <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-gray-700">branch={updateInfo.branch}</span>}
                    {updateInfo.local && <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-gray-700">local={updateInfo.local}</span>}
                    {updateInfo.remote && <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-gray-700">remote={updateInfo.remote}</span>}
                    {updateInfo.behind !== undefined && <span className={`rounded-md px-2 py-0.5 font-mono ${Number(updateInfo.behind) > 0 ? 'bg-yellow-100 text-yellow-800' : 'bg-green-100 text-green-800'}`}>{Number(updateInfo.behind) > 0 ? `${updateInfo.behind} behind` : 'up to date'}</span>}
                  </div>
                )}
                {updateInfo && !updateInfo.error && Number(updateInfo.behind) > 0 && updateInfo.changes?.length > 0 && (
                  <div className="rounded-md border border-yellow-200 bg-yellow-50 p-3">
                    <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-yellow-800">What's in this update ({updateInfo.changes.length})</div>
                    <ul className="list-disc space-y-0.5 pl-5 text-sm text-yellow-900">
                      {updateInfo.changes.map((c, i) => <li key={i}>{c}</li>)}
                    </ul>
                  </div>
                )}
                {selfUpdateAvailable(updateInfo, updateResult) ? (
                  <>
                    <button onClick={runSelfUpdate} disabled={!!updateBusy} className="btn-primary inline-flex items-center gap-2" title="Fetch, hard-reset and rebuild this controller to the tracked upstream commit.">{updateBusy === 'update' && <span className="spinner" aria-hidden="true"></span>}Update now</button>
                    <p className="text-xs text-gray-500">Fetches + hard-resets the deploy tree to the tracked upstream, then rebuilds. Uncommitted local changes in the deploy tree are discarded. The dashboard restarts — reconnect in a few minutes.</p>
                  </>
                ) : updateInfo && !updateInfo.error && !updateResult?.running && (
                  <p className="text-sm text-gray-600">This controller is already on the latest commit of its upstream. Use Check to look again.</p>
                )}
              </>
            )}
            <div className="space-y-3 border-t border-gray-200 pt-3">
              <div className="flex flex-wrap gap-2" role="tablist">
                <button type="button" role="tab" aria-selected={updateView === 'latest'} onClick={() => showUpdateView('latest')} className={updateView === 'latest' ? 'btn-primary text-xs' : 'btn-secondary text-xs'} title="Log of the most recent update run.">Latest run</button>
                <button type="button" role="tab" aria-selected={updateView === 'history'} onClick={() => showUpdateView('history')} className={updateView === 'history' ? 'btn-primary text-xs' : 'btn-secondary text-xs'} title="Every update run on this controller, by date.">History</button>
              </div>
              {updateView === 'latest' && updateResult && (
                <div className={`rounded-md border p-3 text-sm ${updateResult.error ? 'border-red-200 bg-red-50 text-red-800' : updateResult.running ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-green-200 bg-green-50 text-green-900'}`}>
                  <div className="flex items-center gap-2 font-medium">
                    {updateResult.running && <span className="spinner" aria-hidden="true"></span>}
                    {updateResult.error ? updateResult.error : updateResult.running ? 'Stack Manager update is running…' : (updateResult.note || 'Update completed.')}
                  </div>
                  {updateResult.output && <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">{updateResult.output}</pre>}
                </div>
              )}
              {updateView === 'latest' && !updateResult && <p className="text-sm text-gray-500">No update has been run from this page yet.</p>}
              {updateView === 'history' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-gray-500">Each update run is kept separately. The newest 30 are kept.</p>
                    <button type="button" onClick={loadUpdateHistory} disabled={!!updateHistoryBusy} className="btn-secondary inline-flex items-center gap-2 text-xs" title="Reload the run list.">{updateHistoryBusy === 'list' && <span className="spinner" aria-hidden="true"></span>}Refresh</button>
                  </div>
                  {updateHistory?.error && <div className="text-sm text-red-700">{updateHistory.error}</div>}
                  {Array.isArray(updateHistory) && updateHistory.length === 0 && <p className="text-sm text-gray-500">No update runs recorded on this controller yet.</p>}
                  {Array.isArray(updateHistory) && groupUpdateRunsByDay(updateHistory).map(day => (
                    <div key={day.label}>
                      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">{day.label}</div>
                      <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
                        {day.runs.map(run => (
                          <li key={run.id} className="p-2">
                            <button type="button" onClick={() => openUpdateHistoryRun(run)} className="flex w-full flex-wrap items-center gap-2 text-left text-sm" title="Show or hide this run's log.">
                              <span className="font-mono text-gray-800">{new Date(run.time).toLocaleTimeString()}</span>
                              <Badge tone={updateRunTone(run.result)}>{run.result}</Badge>
                              {run.commit && <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700">{run.commit}</span>}
                              {run.current && <span className="text-xs text-gray-500">latest</span>}
                              {updateHistoryBusy === run.id && <span className="spinner" aria-hidden="true"></span>}
                              <span className="ml-auto text-xs text-blue-700">{updateHistoryRun?.id === run.id ? 'Hide log' : 'View log'}</span>
                            </button>
                            {updateHistoryRun?.id === run.id && (
                              updateHistoryRun.error
                                ? <div className="mt-2 text-sm text-red-700">{updateHistoryRun.error}</div>
                                : <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">{updateHistoryRun.output || '(empty log)'}</pre>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {admin && activeTab === 'ssl' && (
        <div className="space-y-4">
          <div className="section-panel">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-950">Current Certificate</h2>
                <p className="text-sm text-gray-600">nginx terminates TLS with the cert files under <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">STATE_DIR/ssl/</code>. Reads directly from the running container.</p>
              </div>
              <button type="button" className="btn-secondary" onClick={loadSslInfo} disabled={sslLoading} title="Re-read the certificate from disk.">
                {sslLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
            {!sslInfo && <p className="text-sm text-gray-500">Loading cert info…</p>}
            {sslInfo && (
              <dl className="grid gap-3 text-sm md:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Mode</dt>
                  <dd className="font-medium text-gray-950">
                    {sslInfo.mode === 'letsencrypt' ? "Let's Encrypt" : sslInfo.mode === 'self-signed' ? 'Self-signed' : sslInfo.mode || 'unknown'}
                    {sslInfo.self_signed && sslInfo.mode !== 'self-signed' && <span className="ml-2 text-xs text-gray-500">(cert is self-signed)</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Common Name</dt>
                  <dd className="font-medium text-gray-950">{sslInfo.cn || '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Issuer</dt>
                  <dd className="text-gray-800">{sslInfo.issuer || '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Expires</dt>
                  <dd className={sslInfo.days_left < 15 ? 'text-red-700' : sslInfo.days_left < 45 ? 'text-yellow-700' : 'text-gray-800'}>
                    {sslInfo.not_after ? new Date(sslInfo.not_after).toLocaleString() : '—'}
                    {typeof sslInfo.days_left === 'number' && <span className="ml-2 text-xs text-gray-500">({sslInfo.days_left} days)</span>}
                  </dd>
                </div>
                <div className="md:col-span-2">
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Subject Alternative Names</dt>
                  <dd className="text-gray-800">
                    {sslInfo.sans && sslInfo.sans.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {sslInfo.sans.map(san => (
                          <span key={san} className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs">{san}</span>
                        ))}
                      </div>
                    ) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">HTTP port (redirect)</dt>
                  <dd className="text-gray-800">{sslInfo.http_port}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-gray-500">HTTPS port</dt>
                  <dd className="text-gray-800">{sslInfo.ssl_port}</dd>
                </div>
                <div className="md:col-span-2">
                  <dt className="text-xs uppercase tracking-wide text-gray-500">Let's Encrypt ready</dt>
                  <dd className={sslInfo.letsencrypt_ready ? 'text-green-700' : 'text-yellow-700'}>
                    {sslInfo.letsencrypt_ready ? 'Yes — ports match HTTP-01 requirements (80/443).' : (sslInfo.letsencrypt_reason || 'No.')}
                  </dd>
                </div>
              </dl>
            )}
          </div>

          <div className="section-panel">
            <form onSubmit={regenerateSelfSigned} className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-950">Regenerate self-signed</h2>
                <p className="text-sm text-gray-600">Writes a fresh cert to <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">STATE_DIR/ssl/</code> and sends SIGHUP to nginx. Browsers will still show an untrusted-issuer warning until the CA is imported.</p>
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                <label className="text-sm">
                  <span className="text-gray-700">Common name</span>
                  <input type="text" className="input mt-1 w-full" value={sslSelfSignedForm.cn} onChange={e => setSslSelfSignedForm({ ...sslSelfSignedForm, cn: e.target.value })} placeholder="stack.example.com" required />
                </label>
                <label className="text-sm">
                  <span className="text-gray-700">Extra SANs (comma-separated)</span>
                  <input type="text" className="input mt-1 w-full" value={sslSelfSignedForm.extra_sans} onChange={e => setSslSelfSignedForm({ ...sslSelfSignedForm, extra_sans: e.target.value })} placeholder="10.0.0.5, api.example.com" />
                </label>
                <label className="text-sm">
                  <span className="text-gray-700">Days valid</span>
                  <input type="number" min="1" max="3650" className="input mt-1 w-full" value={sslSelfSignedForm.days} onChange={e => setSslSelfSignedForm({ ...sslSelfSignedForm, days: e.target.value })} />
                </label>
              </div>
              <div>
                <button type="submit" className="btn-primary" title="Regenerate self-signed cert and reload nginx.">Regenerate</button>
              </div>
            </form>
          </div>

          <div className="section-panel">
            <form onSubmit={enableLetsEncrypt} className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-950">Switch to Let's Encrypt</h2>
                <p className="text-sm text-gray-600">
                  HTTP-01 challenge via certbot. Requires <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">WEB_HTTP_PORT=80</code>, <code className="rounded bg-gray-100 px-1 py-0.5 text-xs">WEB_SSL_PORT=443</code>, and the domain’s DNS pointed at this host. Use <em>staging</em> first to avoid the production rate limit.
                </p>
                {!sslInfo?.letsencrypt_ready && (
                  <div className="mt-2 rounded-md border border-yellow-200 bg-yellow-50 p-3 text-sm text-yellow-900">
                    <div className="font-medium">Ports aren’t Let’s Encrypt-ready ({sslInfo?.http_port}/{sslInfo?.ssl_port}).</div>
                    <p className="mt-1">One click sets them to the standard 80/443 in <code className="rounded bg-white px-1">.env</code>. You then restart the stack to apply.</p>
                    <button type="button" onClick={prepareLEPorts} className="btn-secondary mt-2">Set ports to 80/443</button>
                  </div>
                )}
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                <label className="text-sm">
                  <span className="text-gray-700">Domain</span>
                  <input type="text" className="input mt-1 w-full" value={sslLeForm.domain} onChange={e => setSslLeForm({ ...sslLeForm, domain: e.target.value })} placeholder="stack.example.com" required />
                </label>
                <label className="text-sm">
                  <span className="text-gray-700">Contact email</span>
                  <input type="email" className="input mt-1 w-full" value={sslLeForm.email} onChange={e => setSslLeForm({ ...sslLeForm, email: e.target.value })} placeholder="ops@example.com" required />
                </label>
                <label className="mt-6 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={sslLeForm.staging} onChange={e => setSslLeForm({ ...sslLeForm, staging: e.target.checked })} />
                  <span>Use Let's Encrypt staging</span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" className="btn-primary" disabled={!sslInfo?.letsencrypt_ready} title={sslInfo?.letsencrypt_ready ? 'Request cert now' : 'Change WEB_HTTP_PORT=80 and WEB_SSL_PORT=443 in .env first, then redeploy.'}>
                  Issue certificate
                </button>
                <button type="button" className="btn-secondary" onClick={renewLetsEncrypt} disabled={sslInfo?.mode !== 'letsencrypt'} title="Trigger certbot renew now.">
                  Renew now
                </button>
                {!sslInfo?.letsencrypt_ready && (
                  <span className="text-xs text-yellow-700">Ports are not set to 80/443 — update <code className="rounded bg-gray-100 px-1 py-0.5">.env</code> and redeploy before requesting.</span>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {admin && activeTab === 'proxy' && (
        <div className="space-y-4">
          <div className="section-panel">
            <h2 className="text-lg font-semibold text-gray-950">Reverse Proxy (Nginx Proxy Manager)</h2>
            <p className="mt-1 text-sm text-gray-600">{npmStatus?.connected ? 'Connected to NPM. Manage proxy hosts below.' : 'Set up a reverse proxy when you have real domain names and want per-domain HTTPS via Let\'s Encrypt.'}</p>
          </div>

          {!npmStatus?.connected && (
            <>
              {npmStatus?.detection_available === false ? (
                <div className="section-panel space-y-2 border-red-300 bg-red-50">
                  <h3 className="text-base font-semibold text-red-950">NPM deployment safety check unavailable</h3>
                  <p className="text-sm text-red-900">Stack Manager could not inspect Docker for an existing NPM container, so deployment is disabled. Restore Docker access, then reload this page.</p>
                </div>
              ) : npmStatus?.detected ? (
                <div className="section-panel space-y-2 border-amber-300 bg-amber-50">
                  <h3 className="text-base font-semibold text-amber-950">Existing Nginx Proxy Manager detected</h3>
                  <p className="text-sm text-amber-900">
                    Stack Manager will not deploy or replace it. Connect the existing instance below; this only uses the NPM API and leaves its proxy hosts, database, certificates, Compose files, and volumes untouched.
                  </p>
                  <div className="flex flex-wrap gap-2 text-xs text-amber-800">
                    {npmStatus.compose_project && <span>Compose project: <code>{npmStatus.compose_project}</code></span>}
                    {npmStatus.container_state && <span>Container: <code>{npmStatus.container_state}</code></span>}
                  </div>
                </div>
              ) : (
                <div className="section-panel space-y-3 border-blue-200 bg-blue-50">
                  <h3 className="text-base font-semibold text-blue-950">One-click deploy</h3>
                  <p className="text-sm text-blue-900">Deploy Nginx Proxy Manager from the built-in template and prefill the connection form below. It binds host ports 80 (HTTP), 443 (HTTPS), and 81 (admin).</p>
                  <button className="btn-primary inline-flex items-center gap-2" onClick={deployNpm} disabled={deployingNpm} title="Create and start the nginx-proxy-manager project, then prefill the connection form with its admin URL and default login.">
                    {deployingNpm && <span className="spinner" aria-hidden="true"></span>}
                    {deployingNpm ? 'Deploying…' : 'Deploy Nginx Proxy Manager'}
                  </button>
                  <p className="text-xs text-blue-800">One click deploys NPM only when no existing NPM container is present, sets a secure admin password automatically, and connects Stack Manager over localhost.</p>
                  {npmCreds && (
                    <div className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900">
                      <div className="font-semibold">NPM deployed &amp; connected. Save these — this is also your NPM admin login:</div>
                      <div className="mt-2 grid gap-1 font-mono text-xs">
                        <div>Admin UI: <span className="font-semibold">http://{configuredOrBrowserHost(configuredConnectionHost)}:81</span></div>
                        <div>Login: <span className="font-semibold">{npmCreds.login}</span></div>
                        <div>Password: <span className="select-all font-semibold">{npmCreds.password}</span></div>
                      </div>
                      <div className="mt-2 text-xs">Change it any time inside NPM. This is shown once.</div>
                    </div>
                  )}
                </div>
              )}

              {npmStatus?.detection_available !== false && !npmStatus?.detected && <div className="section-panel space-y-3">
                <h3 className="text-base font-semibold text-gray-950">Manual setup (alternative)</h3>
                <ol className="list-decimal space-y-3 pl-5 text-sm text-gray-700">
                  <li>
                    <span className="font-medium">Deploy NPM from the Stack Catalog.</span> Go to <Link to="/catalog" className="underline text-blue-700">Stack Catalog</Link>, search for <code className="rounded bg-gray-100 px-1">nginx-proxy-manager</code>, and click <span className="font-medium">Spin it Up</span>. It binds ports 80 (HTTP), 443 (HTTPS), and 81 (admin).
                  </li>
                  <li>
                    <span className="font-medium">Resolve port conflicts.</span> If Stack Manager's web container also binds port 80, change <code className="rounded bg-gray-100 px-1">WEB_HTTP_PORT</code> in <Link to="/settings?tab=general" className="underline text-blue-700">Settings &gt; General</Link> to a different port or set it to <code className="rounded bg-gray-100 px-1">0</code> to disable. Restart the stack afterward.
                  </li>
                  <li>
                    <span className="font-medium">Log into NPM admin.</span> Open <code className="rounded bg-gray-100 px-1">http://&lt;host-ip&gt;:81</code>. Default credentials: <code className="rounded bg-gray-100 px-1">admin@example.com</code> / <code className="rounded bg-gray-100 px-1">changeme</code>. <strong>Change the password immediately.</strong>
                  </li>
                  <li>
                    <span className="font-medium">Connect below.</span> Enter the NPM admin URL and your updated credentials, then click Connect. Once connected, you can manage proxy hosts from this panel.
                  </li>
                </ol>
              </div>}

              <div className="section-panel border-amber-200 bg-amber-50">
                <h3 className="text-base font-semibold text-amber-900">When NOT to use a reverse proxy</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-900">
                  <li>Private networks with no public DNS — Let's Encrypt can't issue certificates for IPs or unreachable domains.</li>
                  <li>Public IPs with no domain — same reason. Use the self-signed cert and accept the browser warning.</li>
                  <li>Single-service hosts — a reverse proxy adds complexity. The built-in nginx with a self-signed cert is simpler.</li>
                </ul>
              </div>
            </>
          )}

          <div className="section-panel space-y-3">
            <h3 className="text-base font-semibold text-gray-950">NPM Connection</h3>
            {npmStatus?.connected ? (
              <div className="flex flex-wrap items-center gap-3">
                <Badge tone="green">connected</Badge>
                {npmStatus?.url && <span className="font-mono text-sm text-gray-600">{npmStatus.url}</span>}
                <button className="btn-danger" onClick={disconnectNpm} title="Forget the saved NPM connection here. NPM and its proxy hosts are left untouched.">Disconnect</button>
              </div>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="NPM Admin URL" hint="e.g. http://78.109.20.111:81">
                    <input className="input" title="Nginx Proxy Manager admin API URL" value={npmForm.url} onChange={e => setNpmForm({ ...npmForm, url: e.target.value })} placeholder={npmStatus?.suggested_url || 'http://localhost:81'} />
                  </Field>
                  <Field label="Admin Email" hint="Example only: admin@example.com. Enter the email actually configured in NPM.">
                    <input className="input" title="Nginx Proxy Manager administrator email" type="email" value={npmForm.email} onChange={e => setNpmForm({ ...npmForm, email: e.target.value })} placeholder="admin@example.com" autoComplete="username" />
                  </Field>
                  <Field label="Password">
                    <input className="input" title="Nginx Proxy Manager administrator password" type="password" value={npmForm.password} onChange={e => setNpmForm({ ...npmForm, password: e.target.value })} placeholder="changeme" />
                  </Field>
                </div>
                <div className="flex items-center gap-3">
                  <button className="btn-primary" onClick={connectNpm}>Connect</button>
                  {npmStatus && !npmStatus.connected && npmStatus.configured && <Badge tone="red">disconnected</Badge>}
                </div>
              </>
            )}
          </div>

          {npmStatus?.connected && (
            <>
              <div className="section-panel space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-gray-950">Proxy Hosts ({npmHosts.length})</h3>
                  <span className="text-xs text-gray-500" title="NPM's admin (:81) is bound to localhost and reached only over the internal network. Publish it with 'NPM admin (SSL)' below to open it in a browser.">admin :81 is internal-only</span>
                </div>
                {npmHosts.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="py-2">Domain(s)</th><th>Forward</th><th>Status</th><th>SSL</th><th className="text-right">Actions</th></tr></thead>
                      <tbody>
                        {npmHosts.map(host => {
                          const enabled = host.enabled !== false && host.enabled !== 0;
                          const domains = (host.domain_names || []).join(', ');
                          return (
                            <tr key={host.id} className="border-b border-gray-100">
                              <td className="py-2 font-mono text-xs">{domains}</td>
                              <td className="text-xs text-gray-600">{host.forward_scheme}://{host.forward_host}:{host.forward_port}</td>
                              <td>{enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>}</td>
                              <td>{host.certificate_id > 0 ? <Badge tone="green">SSL</Badge> : <Badge tone="gray">none</Badge>}</td>
                              <td className="text-right">
                                <div className="flex justify-end gap-2">
                                  <button className="mini-button" title={`${enabled ? 'Disable' : 'Enable'} this proxy host without deleting its configuration`} onClick={() => toggleProxyHost(host.id, domains, !enabled)}>{enabled ? 'Disable' : 'Enable'}</button>
                                  <button className="mini-danger" title="Permanently delete this proxy host" onClick={() => deleteProxyHost(host.id, domains)}>Delete</button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {npmHosts.length === 0 && <p className="text-sm text-gray-500">No proxy hosts configured yet. Add one below. (NPM&rsquo;s admin is internal-only; publish it via &ldquo;NPM admin (SSL)&rdquo; to manage it in a browser.)</p>}
              </div>

              <div className="section-panel space-y-3">
                <h3 className="text-base font-semibold text-gray-950">Add Proxy Host</h3>
                <div className="text-sm text-gray-600">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-gray-700">Quick targets:</span>
                    <button className="rounded bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800 hover:bg-violet-200" onClick={proxyThisUI} title="Fill the form to proxy this Stack Manager dashboard (forwards to this host over HTTPS). Enter your domain, then Create.">Stack Manager UI</button>
                    <button className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 hover:bg-emerald-200" onClick={secureNpmAdmin} title="Fill the form to put NPM's own admin UI on HTTPS via a subdomain + Let's Encrypt, so you stop using the insecure :81.">NPM admin (SSL)</button>
                    {npmSuggestions.map(s => (
                      <button key={s.name} className="rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-800 hover:bg-blue-100" onClick={() => {
                        const portMatch = s.ports.match(/(\d+)->(\d+)/);
                        setNpmHostForm({ forward_scheme: 'http', forward_host: npmGateway || configuredOrBrowserHost(configuredConnectionHost), forward_port: portMatch ? portMatch[1] : '', domain: s.name + '.example.com' });
                      }} title={s.ports}>{s.name}</button>
                    ))}
                  </div>
                  {npmSuggestions.length === 0 && <p className="mt-1 text-xs text-gray-500">No running projects with exposed ports detected — use the Stack Manager UI target or fill the form manually.</p>}
                </div>
                <div className="grid gap-2 sm:grid-cols-4">
                  <Field label="Domain">
                    <input className="input" value={npmHostForm.domain} onChange={e => setNpmHostForm({ ...npmHostForm, domain: e.target.value })} placeholder="app.example.com" />
                  </Field>
                  <Field label="Forward Host" hint={npmGateway ? `for this host use ${npmGateway} (Docker gateway), not the public IP` : 'for a service on this host, use the Docker gateway or a container name — not the public IP'}>
                    <input className="input" value={npmHostForm.forward_host} onChange={e => setNpmHostForm({ ...npmHostForm, forward_host: e.target.value })} placeholder={npmGateway || configuredOrBrowserHost(configuredConnectionHost)} />
                  </Field>
                  <Field label="Forward Port">
                    <input className="input" type="number" value={npmHostForm.forward_port} onChange={e => setNpmHostForm({ ...npmHostForm, forward_port: e.target.value })} placeholder="8080" />
                  </Field>
                  <Field label="Scheme">
                    <select className="input" value={npmHostForm.forward_scheme} onChange={e => setNpmHostForm({ ...npmHostForm, forward_scheme: e.target.value })}>
                      <option value="http">http</option>
                      <option value="https">https</option>
                    </select>
                  </Field>
                </div>
                <div className="rounded-md border border-gray-200 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-800" title="Request a Let's Encrypt certificate for the domain during creation. The domain must publicly resolve to this host and port 80 must be reachable for the HTTP-01 challenge.">
                    <input type="checkbox" checked={!!npmHostForm.letsencrypt} onChange={e => setNpmHostForm({ ...npmHostForm, letsencrypt: e.target.checked })} />
                    Request a Let&rsquo;s Encrypt certificate (force SSL)
                  </label>
                  {npmHostForm.letsencrypt && (
                    <div className="mt-2">
                      <Field label="Let's Encrypt email">
                        <input className="input" type="email" value={npmHostForm.letsencrypt_email || ''} onChange={e => setNpmHostForm({ ...npmHostForm, letsencrypt_email: e.target.value })} placeholder="you@example.com" />
                      </Field>
                      <p className="mt-1 text-xs text-amber-700">The domain must publicly resolve to this host and port 80 must be reachable, or issuance fails. For private/IP-only hosts, leave this off and use HTTP.</p>
                    </div>
                  )}
                </div>
                <button className="btn-primary" onClick={createProxyHost}>Create Proxy Host</button>
                <p className="text-xs text-gray-500">New hosts appear in the Proxy Hosts table above. For SSL, redirects, and advanced options, publish the NPM admin via &ldquo;NPM admin (SSL)&rdquo; above and manage it there.</p>
              </div>

              <div className="section-panel space-y-3">
                <h3 className="text-base font-semibold text-gray-950">NPM Documentation</h3>
                <p className="text-sm text-gray-600">For full proxy host configuration, SSL certificates, redirections, streams, access lists, and advanced settings, use the NPM admin panel. Its admin port is internal-only — publish it with &ldquo;NPM admin (SSL)&rdquo; above to reach it in a browser.</p>
                <div className="flex flex-wrap gap-2">
                  <a href="https://nginxproxymanager.com/guide/" target="_blank" rel="noreferrer" className="btn-secondary inline-flex items-center gap-1">NPM Official Docs</a>
                  <Link to="/docs" className="btn-secondary inline-flex items-center gap-1">Stack Manager Docs</Link>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {admin && activeTab === 'backups' && (
        <div className="section-panel">
          <div className="mb-4 flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-gray-950">Backup Endpoints</h2>
            <p className="text-sm text-gray-600">Configure local, mounted, FTP, SFTP, and S3 destinations. CIFS and NFS should be mounted on the host and exposed to the server container as paths.</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm text-gray-600">{destinationList.length} endpoint{destinationList.length === 1 ? '' : 's'} saved.</div>
            <button type="button" className="btn-primary" onClick={() => { setDestinationForm(emptyDestinationForm); setDestinationFormOpen(true); }} title="Open the endpoint editor.">Add Endpoint</button>
          </div>
          <div className="mt-3">
            <div>
              <table className="w-full table-fixed text-left text-sm">
                <thead><tr className="border-b border-gray-200 text-xs uppercase text-gray-500"><th className="w-[20%] py-2">Name</th><th className="w-[12%]">Type</th><th className="w-[36%]">Path / Target</th><th className="w-[14%]">Status</th><th className="w-[18%] text-right">Actions</th></tr></thead>
                <tbody>
                  {destinationList.map(destination => (
                    <tr key={destination.id} className="border-b border-gray-100 align-top">
                      <td className="py-2 pr-2 font-medium break-all">{destination.name}</td>
                      <td className="pr-2">{destination.type}</td>
                      <td className="pr-2 font-mono text-xs text-gray-600 break-all">{destinationSummary(destination)}</td>
                      <td className="pr-2 break-words">
                        <div>{destination.enabled ? 'enabled' : 'disabled'}{destination.has_secret ? ' - secret saved' : ''}</div>
                        <BackupEndpointTestStatus result={destinationTests[destination.id]} />
                      </td>
                      <td className="space-x-1 text-right whitespace-nowrap">
                        <button disabled={destinationTests[destination.id]?.status === 'testing'} onClick={() => testDestination(destination)} className="mini-button" title="Create and remove a small test file or run a remote upload test with this endpoint.">{destinationTests[destination.id]?.status === 'testing' ? 'Testing…' : 'Test'}</button>
                        <button onClick={() => editDestination(destination)} className="mini-button" title="Load this endpoint into the edit form. Saved secrets are kept unless replaced.">Edit</button>
                        <button onClick={() => deleteDestination(destination)} className="mini-danger" title="Delete this backup endpoint configuration. Existing backup files are not removed.">Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {destinationList.length === 0 && <div className="py-6 text-sm text-gray-500">No backup endpoints configured.</div>}
            </div>
          </div>

          <Modal open={destinationFormOpen} onClose={closeDestinationForm} title={destinationForm.id ? 'Edit Backup Endpoint' : 'Add Backup Endpoint'}>
            <form onSubmit={saveDestination} className="space-y-3">
              <input className="input" placeholder="endpoint name" value={destinationForm.name} onChange={e => setDestinationForm({ ...destinationForm, name: e.target.value })} required title="Friendly name shown in backup dropdowns." />
              <select className="input" value={destinationForm.type} onChange={e => setDestinationForm({ ...destinationForm, type: e.target.value })} title="Choose the backup endpoint type.">
                {DESTINATION_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
              <label className="flex items-center gap-2 text-sm text-gray-700" title="Disabled endpoints stay saved but cannot be selected for new backups.">
                <input type="checkbox" checked={destinationForm.enabled} onChange={e => setDestinationForm({ ...destinationForm, enabled: e.target.checked })} />
                Enabled
              </label>

              {['local', 'mount', 'cifs', 'nfs'].includes(destinationForm.type) && (
                <input className="input" placeholder="/mnt/backups/stack-manager" value={destinationForm.config.path} onChange={e => setDestinationConfig('path', e.target.value)} required title="Absolute path inside the server container. Bind mount host CIFS/NFS paths into the server container before using them here." />
              )}

              {['ftp', 'sftp'].includes(destinationForm.type) && (
                <div className="grid gap-2">
                  <input className="input" placeholder="host" value={destinationForm.config.host} onChange={e => setDestinationConfig('host', e.target.value)} required title="FTP/SFTP host name or IP." />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input className="input" placeholder="port" value={destinationForm.config.port} onChange={e => setDestinationConfig('port', e.target.value)} title="Optional port. Defaults are handled by rclone." />
                    <input className="input" placeholder="username" value={destinationForm.config.username} onChange={e => setDestinationConfig('username', e.target.value)} required title="FTP/SFTP username." />
                  </div>
                  <input className="input" type="password" placeholder={destinationForm.id ? 'password, leave blank to keep saved' : 'password'} value={destinationForm.secrets.password} onChange={e => setDestinationSecret('password', e.target.value)} title="FTP/SFTP password. Leave blank during edits to keep the saved secret." />
                  {destinationForm.type === 'sftp' && (
                    <div className="rounded-md border border-gray-200 bg-gray-50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-medium text-gray-800">SSH private key</div>
                        <button type="button" className="mini-button" onClick={generateSSHKey} title="Generate a fresh Ed25519 key on the server. Paste the returned public key into the SFTP server's ~/.ssh/authorized_keys.">Generate Ed25519 key</button>
                      </div>
                      <textarea
                        className="input mt-2 font-mono text-xs"
                        rows={4}
                        placeholder={'Paste private key (OpenSSH PEM, -----BEGIN OPENSSH PRIVATE KEY----- ...) or click Generate.\nLeave blank on edit to keep the saved key.'}
                        value={destinationForm.secrets.private_key}
                        onChange={e => setDestinationSecret('private_key', e.target.value)}
                        title="Private key content. Stored encrypted-at-rest in MariaDB alongside the password."
                      />
                      <input className="input mt-2" placeholder="Advanced: key_file inside container (leave blank if pasting a key above)" value={destinationForm.config.key_file} onChange={e => setDestinationConfig('key_file', e.target.value)} title="Optional path to a private key file already inside the server container. Only needed if you don't want to paste the key above." />
                      {destinationPublicKey && (
                        <div className="mt-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-medium uppercase text-gray-500">Public key — paste into the SFTP server</div>
                            <button type="button" className="mini-button" onClick={() => copyToClipboard('sftp-pub', destinationPublicKey)}>{copiedKey === 'sftp-pub' ? 'Copied' : 'Copy'}</button>
                          </div>
                          <pre className="mt-1 whitespace-pre-wrap break-all rounded bg-gray-950 p-2 font-mono text-xs text-gray-100">{destinationPublicKey}</pre>
                          <div className="mt-1 text-xs text-gray-600">On the SFTP host, append this line to <code className="rounded bg-gray-100 px-1">~/.ssh/authorized_keys</code> for user <code className="rounded bg-gray-100 px-1">{destinationForm.config.username || '(username)'}</code>.</div>
                        </div>
                      )}
                    </div>
                  )}
                  <input className="input" placeholder="remote/path" value={destinationForm.config.remote_path} onChange={e => setDestinationConfig('remote_path', e.target.value)} title="Remote directory for uploaded backup archives." />
                </div>
              )}

              {destinationForm.type === 's3' && (
                <div className="grid gap-2">
                  <input className="input" placeholder="bucket" value={destinationForm.config.bucket} onChange={e => setDestinationConfig('bucket', e.target.value)} required title="S3 bucket name." />
                  <input className="input" placeholder="prefix, e.g. stack-manager/docker01" value={destinationForm.config.prefix} onChange={e => setDestinationConfig('prefix', e.target.value)} title="Optional object prefix inside the bucket." />
                  <input className="input" placeholder="endpoint, e.g. https://s3.amazonaws.com" value={destinationForm.config.endpoint} onChange={e => setDestinationConfig('endpoint', e.target.value)} title="Optional endpoint for S3-compatible storage." />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input className="input" placeholder="region" value={destinationForm.config.region} onChange={e => setDestinationConfig('region', e.target.value)} title="Optional region." />
                    <input className="input" placeholder="provider" value={destinationForm.config.provider} onChange={e => setDestinationConfig('provider', e.target.value)} title="rclone S3 provider. Use Other for generic S3-compatible endpoints." />
                  </div>
                  <input className="input" type="password" placeholder={destinationForm.id ? 'access key, leave blank to keep saved' : 'access key'} value={destinationForm.secrets.access_key_id} onChange={e => setDestinationSecret('access_key_id', e.target.value)} title="S3 access key ID. Leave blank during edits to keep the saved value." />
                  <input className="input" type="password" placeholder={destinationForm.id ? 'secret key, leave blank to keep saved' : 'secret key'} value={destinationForm.secrets.secret_access_key} onChange={e => setDestinationSecret('secret_access_key', e.target.value)} title="S3 secret access key. Leave blank during edits to keep the saved value." />
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button className="btn-primary" title="Save this backup endpoint in MariaDB.">Save Endpoint</button>
                <button type="button" onClick={closeDestinationForm} className="btn-secondary" title="Close without saving.">Cancel</button>
              </div>
            </form>
          </Modal>
        </div>
      )}

      {admin && activeTab === 'firewall' && (
        <div className="space-y-4">
          <div className="section-panel">
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold text-gray-950">Firewall (ConfigServer csf/lfd)</h2>
              <p className="text-sm text-gray-600">
                Drives csf on the host through a scoped root helper at <code className="rounded bg-gray-100 px-1">/usr/local/sbin/stack-manager-csf</code>. Successful logins allow-list the caller&apos;s IP automatically. Upstream: <a className="underline" href="https://github.com/Black-HOST/csf" target="_blank" rel="noreferrer">Black-HOST/csf</a>.
              </p>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-4">
              <div className="rounded-md border border-gray-200 bg-gray-50 p-3">
                <div className="text-xs uppercase text-gray-500">Installed</div>
                <div className="mt-1 text-sm font-medium">{firewallStatus?.installed ? 'yes' : 'no'}</div>
              </div>
              <div className="rounded-md border border-gray-200 bg-gray-50 p-3">
                <div className="text-xs uppercase text-gray-500">LFD active</div>
                <div className="mt-1 text-sm font-medium">{firewallStatus?.lfd_active ? 'yes' : 'no'}</div>
              </div>
              <div className="rounded-md border border-gray-200 bg-gray-50 p-3" title="TESTING=1 in csf.conf means csf writes rules but flushes on lfd restart.">
                <div className="text-xs uppercase text-gray-500">Testing mode</div>
                <div className="mt-1 text-sm font-medium">{firewallStatus?.testing_mode || '-'}</div>
              </div>
              <div className="rounded-md border border-gray-200 bg-gray-50 p-3">
                <div className="text-xs uppercase text-gray-500">iptables rules</div>
                <div className="mt-1 text-sm font-medium">{firewallStatus?.iptables_rules ?? '-'}</div>
              </div>
            </div>
            {firewallStatus?.version && <div className="mt-2 text-xs font-mono text-gray-600 break-all">{firewallStatus.version}</div>}
            {firewallStatus && firewallStatus.helper_installed === false && (
              <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3">
                <div className="text-sm font-medium text-amber-900">Host helper script not installed</div>
                <p className="mt-1 text-xs text-amber-900">The server container drives csf through <code className="rounded bg-white/60 px-1">/usr/local/sbin/stack-manager-csf</code> on the host. Install it once on this host before using this panel — no sudoers changes needed.</p>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <pre className="flex-1 whitespace-pre-wrap break-all rounded bg-gray-950 p-2 font-mono text-xs text-gray-100">{firewallStatus.helper_install_hint || 'sudo install -m 750 scripts/stack-manager-csf.sh /usr/local/sbin/stack-manager-csf'}</pre>
                  <button type="button" className="mini-button" onClick={() => copyToClipboard('firewall-helper-hint', firewallStatus.helper_install_hint || 'sudo install -m 750 scripts/stack-manager-csf.sh /usr/local/sbin/stack-manager-csf')} title="Copy the install command.">{copiedKey === 'firewall-helper-hint' ? 'Copied' : 'Copy'}</button>
                </div>
                <p className="mt-2 text-xs text-amber-900">After running that on the host, click <span className="font-medium">Refresh</span> below.</p>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {!firewallStatus?.installed && firewallStatus?.helper_installed !== false && <button className="btn-primary" disabled={firewallBusy} onClick={installFirewall} title="Clone Black-HOST/csf and run its installer via the root helper.">Install csf</button>}
              {firewallStatus?.installed && <>
                <button className="btn-secondary" disabled={firewallBusy} onClick={restartFirewall} title="Run csf -r on the host.">Restart csf</button>
                <button className="btn-secondary" disabled={firewallBusy} onClick={reloadLFD} title="systemctl restart lfd.">Reload lfd</button>
                <button className="mini-danger" disabled={firewallBusy} onClick={uninstallFirewall} title="Run /etc/csf/uninstall.sh. Removes csf and lfd from the host.">Uninstall csf</button>
              </>}
              <button className="btn-secondary" disabled={firewallBusy} onClick={loadFirewall} title="Re-poll status, allow/deny lists, and log tail.">Refresh</button>
            </div>
          </div>

          <div className="section-panel">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-semibold text-gray-950">Your IP</h3>
              <p className="text-sm text-gray-600">Detected from the request. When csf is installed, every successful login already runs an allow for this IP; use the button to force one if the login-time attempt failed.</p>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-gray-800">{firewallMyIP || '(unknown)'}</span>
              <button className="btn-primary" disabled={!firewallStatus?.installed || firewallBusy || !firewallMyIP} onClick={allowMyIP} title="Run csf -a for your detected IP with a Stack Manager comment.">Add my IP</button>
            </div>
          </div>

          {firewallStatus?.installed && (
            <>
              <div className="section-panel">
                <h3 className="text-base font-semibold text-gray-950">Manual allow / deny</h3>
                <div className="mt-3 grid gap-2 md:grid-cols-[1fr_2fr_auto_auto]">
                  <input className="input" placeholder="IP or CIDR (v4 or v6)" value={firewallIPForm.ip} onChange={e => setFirewallIPForm({ ...firewallIPForm, ip: e.target.value })} />
                  <input className="input" placeholder="Comment (letters, digits, space, . _ @ : / -)" value={firewallIPForm.comment} onChange={e => setFirewallIPForm({ ...firewallIPForm, comment: e.target.value })} maxLength={120} />
                  <button className="btn-primary" disabled={firewallBusy} onClick={() => submitFirewallIP('allow')} title="csf -a for IPv4 or csf6 -a for IPv6.">Allow</button>
                  <button className="mini-danger" disabled={firewallBusy} onClick={() => submitFirewallIP('deny')} title="csf -d for IPv4 or csf6 -d for IPv6.">Deny</button>
                </div>
              </div>

              <div className="section-panel">
                <div className="grid gap-6 lg:grid-cols-2">
                  <div>
                    <h3 className="text-base font-semibold text-gray-950">csf.allow ({firewallAllow.length})</h3>
                    <div className="mt-2 max-h-72 overflow-auto rounded border border-gray-200">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-gray-50 text-gray-500"><tr><th className="p-2">IP</th><th className="p-2">Comment</th><th className="p-2 text-right">Action</th></tr></thead>
                        <tbody>
                          {firewallAllow.map(entry => (
                            <tr key={'allow-' + entry.raw} className="border-t border-gray-100">
                              <td className="p-2 font-mono whitespace-nowrap">{entry.ip}</td>
                              <td className="p-2">{entry.comment}</td>
                              <td className="p-2 text-right whitespace-nowrap"><button className="mini-danger" disabled={firewallBusy} onClick={() => removeFirewallIP(entry.ip)} title="Remove from both allow and deny.">Remove</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {firewallAllow.length === 0 && <div className="p-3 text-xs text-gray-500">No allow entries.</div>}
                    </div>
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-gray-950">csf.deny ({firewallDeny.length})</h3>
                    <div className="mt-2 max-h-72 overflow-auto rounded border border-gray-200">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-gray-50 text-gray-500"><tr><th className="p-2">IP</th><th className="p-2">Comment</th><th className="p-2 text-right">Action</th></tr></thead>
                        <tbody>
                          {firewallDeny.map(entry => (
                            <tr key={'deny-' + entry.raw} className="border-t border-gray-100">
                              <td className="p-2 font-mono whitespace-nowrap">{entry.ip}</td>
                              <td className="p-2">{entry.comment}</td>
                              <td className="p-2 text-right whitespace-nowrap"><button className="mini-danger" disabled={firewallBusy} onClick={() => removeFirewallIP(entry.ip)} title="Remove from both allow and deny.">Remove</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {firewallDeny.length === 0 && <div className="p-3 text-xs text-gray-500">No deny entries.</div>}
                    </div>
                  </div>
                </div>
              </div>

              {firewallConf && (
                <div className="section-panel space-y-4">
                  <h3 className="text-base font-semibold text-gray-950">Firewall Settings</h3>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="flex items-center gap-2 text-sm" title="TESTING=1 means csf writes rules but flushes on lfd restart. Disable testing mode once your ports are correct so rules persist.">
                      <input type="checkbox" checked={firewallConfForm.testing === '1'} onChange={e => setFirewallConfForm({ ...firewallConfForm, testing: e.target.checked ? '1' : '0' })} />
                      <span>Testing mode <span className="text-xs text-gray-500">(TESTING)</span></span>
                    </label>
                    <label className="flex items-center gap-2 text-sm" title="Enable Docker compatibility so CSF accommodates Docker's iptables chains.">
                      <input type="checkbox" checked={firewallConfForm.docker === '1'} onChange={e => setFirewallConfForm({ ...firewallConfForm, docker: e.target.checked ? '1' : '0' })} />
                      <span>Docker mode <span className="text-xs text-gray-500">(DOCKER)</span></span>
                    </label>
                    <label className="flex items-center gap-2 text-sm" title="Enable SYN flood protection.">
                      <input type="checkbox" checked={firewallConfForm.synflood === '1'} onChange={e => setFirewallConfForm({ ...firewallConfForm, synflood: e.target.checked ? '1' : '0' })} />
                      <span>SYN flood protection</span>
                    </label>
                    <label className="flex items-center gap-2 text-sm" title="Restrict syslog/kernel logging to prevent log injection attacks. 0=off, 3=most restrictive.">
                      <span className="whitespace-nowrap">Syslog restrict</span>
                      <select className="input w-16" value={firewallConfForm.restrict_syslog || '0'} onChange={e => setFirewallConfForm({ ...firewallConfForm, restrict_syslog: e.target.value })}>
                        <option value="0">0</option><option value="1">1</option><option value="2">2</option><option value="3">3</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="TCP IN (incoming)" hint="Ports people connect TO (SSH, HTTP, HTTPS, etc.)" title="Comma-separated list of allowed incoming TCP ports.">
                      <input className="input font-mono text-xs" value={firewallConfForm.tcp_in || ''} onChange={e => setFirewallConfForm({ ...firewallConfForm, tcp_in: e.target.value })} placeholder="22,80,443" />
                    </Field>
                    <Field label="TCP OUT (outgoing)" hint="Ports your server connects OUT on (DNS, HTTP, SMTP, etc.)" title="Comma-separated list of allowed outgoing TCP ports.">
                      <input className="input font-mono text-xs" value={firewallConfForm.tcp_out || ''} onChange={e => setFirewallConfForm({ ...firewallConfForm, tcp_out: e.target.value })} placeholder="20,21,22,25,53,80,110,113,443" />
                    </Field>
                    <Field label="UDP IN" title="Comma-separated list of allowed incoming UDP ports.">
                      <input className="input font-mono text-xs" value={firewallConfForm.udp_in || ''} onChange={e => setFirewallConfForm({ ...firewallConfForm, udp_in: e.target.value })} placeholder="20,21,53" />
                    </Field>
                    <Field label="UDP OUT" title="Comma-separated list of allowed outgoing UDP ports.">
                      <input className="input font-mono text-xs" value={firewallConfForm.udp_out || ''} onChange={e => setFirewallConfForm({ ...firewallConfForm, udp_out: e.target.value })} placeholder="20,21,53,113,123" />
                    </Field>
                  </div>

                  <div className="flex gap-2">
                    <button className="btn-primary" disabled={firewallBusy} onClick={saveFirewallConf} title="Save changes to csf.conf. Click Restart csf to apply.">Save Settings</button>
                    <button className="btn-secondary" disabled={firewallBusy} onClick={loadFirewallConf}>Reset</button>
                    <button className="btn-secondary" disabled={firewallBusy} onClick={restartFirewall} title="Apply saved settings by running csf -r.">Restart csf</button>
                  </div>
                </div>
              )}

              <div className="section-panel">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-gray-950">Advanced: raw config file</h3>
                  <div className="flex flex-wrap gap-2">
                    <select className="input" value={firewallConfigName} onChange={e => setFirewallConfigName(e.target.value)}>
                      {['csf.conf', 'csf.allow', 'csf.deny', 'csf.ignore', 'csf.pignore'].map(name => <option key={name} value={name}>{name}</option>)}
                    </select>
                    <button className="btn-secondary" disabled={firewallBusy} onClick={() => loadFirewallConfig(firewallConfigName)}>Reload</button>
                    <button className="btn-primary" disabled={firewallBusy || !firewallConfigDirty} onClick={saveFirewallConfig} title="A timestamped backup is written under /var/backups/stack-manager-csf/ before overwriting.">Save</button>
                  </div>
                </div>
                <textarea
                  className="mt-2 w-full rounded border border-gray-200 bg-gray-950 p-3 font-mono text-xs text-gray-100"
                  rows={16}
                  spellCheck={false}
                  value={firewallConfigContent}
                  onChange={e => { setFirewallConfigContent(e.target.value); setFirewallConfigDirty(true); }}
                />
                {firewallConfigDirty && <div className="mt-1 text-xs text-amber-700">Unsaved changes.</div>}
              </div>

              <div className="section-panel">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-gray-950">/var/log/lfd.log</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-xs text-gray-600" title="Number of trailing lines to show. Cap 5000.">Lines
                      <input className="input ml-1 w-24" type="number" min={10} max={5000} value={firewallLogLines} onChange={e => setFirewallLogLines(Number(e.target.value) || 200)} />
                    </label>
                    <button className="btn-secondary" disabled={firewallBusy} onClick={() => loadFirewallLog(firewallLogLines)}>Refresh</button>
                  </div>
                </div>
                <pre className="mt-2 max-h-96 overflow-auto rounded bg-gray-950 p-3 font-mono text-xs text-gray-100 whitespace-pre-wrap break-all">{firewallLog || '(empty)'}</pre>
              </div>

              <div className="section-panel space-y-3">
                <h3 className="text-base font-semibold text-gray-950">CSF Documentation</h3>

                <div className="space-y-4 text-sm text-gray-700">
                  <div>
                    <h4 className="font-semibold text-gray-950">What is CSF?</h4>
                    <p className="mt-1">ConfigServer Security &amp; Firewall (CSF) is an iptables/nftables-based firewall for Linux. It manages INPUT, OUTPUT, and FORWARD chains to control which network traffic is allowed to and from your server. LFD (Login Failure Daemon) monitors log files for repeated failed login attempts and temporarily blocks offending IPs.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Testing Mode vs Production</h4>
                    <p className="mt-1"><strong>Testing mode (TESTING=1)</strong> loads your firewall rules but automatically flushes them after 5 minutes. This is a safety net: if you lock yourself out with a bad rule, wait 5 minutes and your connection will be restored. Once your port rules are verified, uncheck Testing mode and click Restart csf to switch to production mode where rules persist permanently.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Port Configuration</h4>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      <li><strong>TCP IN</strong> — ports other machines connect TO on your server: SSH (22), HTTP (80), HTTPS (443), and any Stack Manager or project ports (8993, 3000, etc.).</li>
                      <li><strong>TCP OUT</strong> — ports your server connects OUT on: DNS (53), HTTP/HTTPS (80, 443), SMTP (25, 587), and Docker registry pulls.</li>
                      <li><strong>UDP IN/OUT</strong> — same concept for UDP. Typically DNS (53), NTP (123), and WireGuard (51820) if used.</li>
                    </ul>
                    <p className="mt-2">If a port is not listed in the appropriate direction, CSF blocks it. Always include your SSH port (usually 22) in TCP IN or you will lose remote access.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">CSF + Docker</h4>
                    <p className="mt-1">Docker and CSF both manage iptables rules. Without configuration, <code className="rounded bg-gray-100 px-1">csf -r</code> (restart) flushes Docker's NAT and FORWARD chains, breaking container networking. Stack Manager handles this automatically:</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      <li><strong>DOCKER=1</strong> in csf.conf tells CSF to accommodate Docker's chains (auto-set during install).</li>
                      <li><strong>csfpost.sh</strong> runs <code className="rounded bg-gray-100 px-1">systemctl restart docker</code> after every <code className="rounded bg-gray-100 px-1">csf -r</code> so Docker cleanly re-creates its chains.</li>
                      <li><strong>csfpre.sh</strong> saves the iptables state before CSF flushes, as a safety backup.</li>
                    </ul>
                    <p className="mt-2">If networking breaks after a CSF restart, use <Link to="/settings?tab=docker" className="font-medium text-blue-700 underline">Docker Settings</Link> and choose Restart Docker.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Allow / Deny Lists</h4>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      <li><strong>csf.allow</strong> — IPs that are always permitted, regardless of port rules. Use for your admin IP, office range, or VPN exit.</li>
                      <li><strong>csf.deny</strong> — IPs that are always blocked. LFD adds entries here when it detects brute-force attacks.</li>
                      <li><strong>csf.ignore</strong> — IPs that LFD should never block (even if they trigger login failures). Useful for monitoring systems that generate auth errors.</li>
                    </ul>
                    <p className="mt-2">Stack Manager auto-allows the caller's IP on every successful dashboard login. This means you can always reach the dashboard from your current IP, even after tightening firewall rules.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Common Scenarios</h4>
                    <div className="mt-1 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead><tr className="border-b border-gray-200 text-gray-500"><th className="py-1 pr-3">Scenario</th><th className="py-1">Ports to add to TCP IN</th></tr></thead>
                        <tbody>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">Web server (HTTP + HTTPS)</td><td className="py-1 font-mono">80, 443</td></tr>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">Stack Manager default</td><td className="py-1 font-mono">8993 (or 443 if using standard ports)</td></tr>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">Nginx Proxy Manager admin</td><td className="py-1 font-mono">81</td></tr>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">Mail server</td><td className="py-1 font-mono">25, 110, 143, 465, 587, 993, 995</td></tr>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">WireGuard VPN</td><td className="py-1 font-mono">51820 (UDP IN)</td></tr>
                          <tr className="border-b border-gray-100"><td className="py-1 pr-3">Docker project on custom port</td><td className="py-1 font-mono">the host-mapped port from docker compose</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Troubleshooting</h4>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      <li><strong>Locked out?</strong> If testing mode was on, wait 5 minutes. If not, access the server via console/IPMI and run <code className="rounded bg-gray-100 px-1">csf -x</code> to disable the firewall temporarily.</li>
                      <li><strong>Docker containers can't reach the internet?</strong> If CSF flushed Docker’s network rules, use Restart Docker in <Link to="/settings?tab=docker" className="font-medium text-blue-700 underline">Docker Settings</Link>.</li>
                      <li><strong>LFD keeps blocking legitimate IPs?</strong> Add them to csf.ignore (not csf.allow — ignore prevents the block; allow overrides it after the fact).</li>
                      <li><strong>High CPU from LFD?</strong> Set <code className="rounded bg-gray-100 px-1">PT_USERMEM</code> and <code className="rounded bg-gray-100 px-1">PT_USERTIME</code> to 0 in csf.conf to disable process tracking if you don't need it.</li>
                    </ul>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Host Setup</h4>
                    <p className="mt-1">CSF is managed from the dashboard but the host needs a one-time helper script install:</p>
                    <pre className="mt-2 rounded bg-gray-950 p-2 font-mono text-xs text-gray-100">sudo install -m 750 scripts/stack-manager-csf.sh /usr/local/sbin/stack-manager-csf</pre>
                    <p className="mt-2">After that, use the Install csf button above. The installer auto-configures Docker mode and creates the csfpre/csfpost scripts.</p>
                  </div>

                  <div>
                    <h4 className="font-semibold text-gray-950">Upstream</h4>
                    <p className="mt-1">Stack Manager uses the community fork at <a className="underline" href="https://github.com/Black-HOST/csf" target="_blank" rel="noreferrer">Black-HOST/csf</a>. The original ConfigServer development was discontinued in August 2025; the community fork continues active maintenance.</p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Modal({ open, onClose, title, children, widthClass = 'max-w-xl' }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-gray-950/60 p-4" onClick={onClose}>
      <div className={`mt-16 w-full ${widthClass} rounded-lg bg-white p-5 shadow-xl`} onClick={e => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-4">
          <h3 className="text-base font-semibold text-gray-950">{title}</h3>
          <button type="button" className="mini-button" onClick={onClose} aria-label="Close">Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Field({ label, title, hint, children }) {
  return (
    <label className="block text-sm" title={title}>
      <span className="mb-1 block font-medium text-gray-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-500">{hint}</span>}
    </label>
  );
}

function ScheduleActionResult({ result, onDismiss }) {
  const running = result.status === 'running';
  const failed = result.status === 'error';
  const output = result.job?.output || '';
  return (
    <div className={`mb-5 rounded-md border-2 p-4 shadow-sm ${failed ? 'border-red-300 bg-red-50' : running ? 'border-blue-300 bg-blue-50' : 'border-green-300 bg-green-50'}`}>
      <div className="mb-2 flex items-start justify-between gap-4">
        <div>
          <div className={`font-semibold ${failed ? 'text-red-900' : running ? 'text-blue-900' : 'text-green-900'}`}>
            {running ? `Running ${result.label}…` : failed ? `${result.label} failed` : `${result.label} completed`}
          </div>
          {result.job?.id && (
            <div className="mt-1 text-xs text-gray-600">
              Session: <span className="font-mono">{result.job.id}</span> · {result.job.status}
            </div>
          )}
          {result.error && <div className="mt-1 text-sm text-red-800">{result.error}</div>}
        </div>
        <button type="button" title="Dismiss this command output." onClick={onDismiss} className="mini-button">Dismiss</button>
      </div>
      <pre className="min-h-24 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-gray-950 p-3 font-mono text-xs text-gray-100">
        {output || (running ? 'Waiting for Docker command output…' : failed ? 'No command output was returned.' : 'Command completed without output.')}
      </pre>
    </div>
  );
}

// Update now is offered only when the controller is behind its upstream or the
// upstream could not be read; an up-to-date controller has nothing to apply.
function selfUpdateAvailable(info, result) {
  if (!info || info.error || result?.running) return false;
  if (Number(info.behind) > 0) return true;
  return !info.remote || info.remote === 'unknown';
}

function updateRunTone(result) {
  if (result === 'ok') return 'green';
  if (result === 'failed') return 'red';
  if (result === 'running') return 'blue';
  if (result === 'incomplete') return 'violet';
  return 'gray';
}

function groupUpdateRunsByDay(runs) {
  const days = [];
  for (const run of runs) {
    const label = new Date(run.time).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
    const last = days[days.length - 1];
    if (last && last.label === label) last.runs.push(run);
    else days.push({ label, runs: [run] });
  }
  return days;
}

function Badge({ tone = 'gray', children }) {
  const tones = {
    gray: 'bg-gray-100 text-gray-700',
    green: 'bg-green-100 text-green-800',
    red: 'bg-red-100 text-red-800',
    blue: 'bg-blue-100 text-blue-800',
    violet: 'bg-violet-100 text-violet-800',
  };
  return <span className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${tones[tone] || tones.gray}`}>{children}</span>;
}

function formatDate(value) {
  if (!value) return 'none';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'none';
  return date.toLocaleString();
}

function scheduleRunTone(status) {
  if (status === 'failed') return 'red';
  if (status === 'completed') return 'green';
  if (status === 'running' || status === 'started' || status === 'pending' || status === 'claimed') return 'blue';
  return 'gray';
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatCadence(schedule) {
  const tod = schedule.time_of_day || '00:00';
  switch (schedule.cadence) {
    case 'daily': return `Daily ${tod} server time`;
    case 'weekly': return `${WEEKDAY_LABELS[schedule.day_of_week] || '?'} ${tod} server time`;
    case 'monthly': return `${ordinal(schedule.day_of_month)} ${tod} server time`;
    default: return `${schedule.interval_minutes}m`;
  }
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function destinationSummary(destination) {
  const config = destination.config || {};
  if (['local', 'mount', 'cifs', 'nfs'].includes(destination.type)) return config.path || '';
  if (['ftp', 'sftp'].includes(destination.type)) {
    const port = config.port ? `:${config.port}` : '';
    const path = config.remote_path ? `/${config.remote_path}` : '';
    return `${config.host || ''}${port}${path}`;
  }
  if (destination.type === 's3') {
    const prefix = config.prefix ? `/${config.prefix}` : '';
    return `${config.bucket || ''}${prefix}`;
  }
  return '';
}
