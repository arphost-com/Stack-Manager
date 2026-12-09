export const updateBlockedReason = (project) => {
  if (project?.controller) return 'Use Settings > Update to update Stack Manager itself.';
  if (project?.update_policy?.effective_policy === 'no_updates') return project.update_policy?.no_updates_reason || 'Updates are disabled for this project.';
  if (!project?.update_status?.checked) return 'No update check has run yet.';
  if (!project?.update_status?.available) return 'No image updates were available at the last check.';
  return '';
};

export const canRunImageUpdate = (project) => updateBlockedReason(project) === '';

// Manual Pull downloads images without recreating containers and does not
// depend on scheduled check results or the automatic update policy.
export const CONTROLLER_LIFECYCLE_REASON = 'Stack Manager cannot start, stop or restart itself from here: the dashboard would go down mid-request. Use Settings > Update.';

export const projectActionBlockedReason = (project, action) => {
  if (project?.controller && (action === 'up' || action === 'restart' || action === 'down')) return CONTROLLER_LIFECYCLE_REASON;
  if ((action === 'down' || action === 'restart') && (project?.containers?.length || 0) === 0) {
    return action === 'down' ? 'Already stopped: this project has no containers.' : 'Nothing to restart: start the project first.';
  }
  if (action === 'pull') return project?.controller ? 'Use Settings > Update to update Stack Manager itself.' : '';
  if (action === 'update') {
    if (project?.controller) return 'Use Settings > Update to update Stack Manager itself.';
    if (project?.update_policy?.effective_policy === 'no_updates') return project.update_policy?.no_updates_reason || 'Updates are disabled for this project.';
  }
  return '';
};

export const canRunProjectAction = (project, action) => projectActionBlockedReason(project, action) === '';

export const updateStatusLabel = (project) => {
  const status = project?.update_status || {};
  if (project?.controller) return 'self-update only';
  if (project?.update_policy?.effective_policy === 'no_updates') return 'disabled';
  if (!status.checked) return 'not checked';
  if (status.available) return `${status.count || 1} available`;
  if (status.error) return 'check warning';
  return 'current';
};

export const updateStatusTone = (project) => {
  const status = project?.update_status || {};
  if (project?.controller) return 'blue';
  if (project?.update_policy?.effective_policy === 'no_updates') return 'amber';
  if (!status.checked) return 'gray';
  if (status.available) return 'green';
  if (status.error) return 'amber';
  return 'gray';
};
