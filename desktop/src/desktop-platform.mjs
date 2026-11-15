import path from 'node:path';

export function venvPython(directory) {
  return process.platform === 'win32'
    ? path.join(directory, 'Scripts', 'python.exe')
    : path.join(directory, 'bin', 'python');
}

export function desktopPython(project) {
  return venvPython(path.join(project, 'desktop', '.venv'));
}
