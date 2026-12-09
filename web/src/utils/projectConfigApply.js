import { projectState } from './projectState.js';

export function projectConfigApplyLabel(project, file) {
  const composeFile = project?.compose_file?.split('/').pop();
  if (!project || project.controller || !file) return '';
  if (file !== '.env' && file !== 'compose.override.yml' && file !== composeFile) return '';
  const active = ['running', 'restarting', 'paused'].includes(projectState(project));
  return active ? 'Apply changes' : 'Start';
}
