#!/usr/bin/env python3
"""Serve HALI locally with isolated, persistent analysis sessions (no database)."""
import os
from pathlib import Path
import sys

repo = Path(__file__).resolve().parents[1]
data = Path.home() / '.local/share/carcosa-analysis'
data.mkdir(parents=True, exist_ok=True)
for name in ('models', 'configs'):
    link = data / name
    if not link.exists() and not link.is_symlink():
        link.symlink_to(repo / name, target_is_directory=True)
os.chdir(data)
env = dict(os.environ)
env.pop('DATABASE_URL', None)
env['PYTHONPATH'] = str(repo)
env['PYTHONDONTWRITEBYTECODE'] = '1'
env['CONDA_NO_PLUGINS'] = 'true'
print(f'HALI: http://127.0.0.1:8766/static/hali/ — data: {data}', flush=True)
os.execve(str(repo / '.venv/bin/python'), [str(repo / '.venv/bin/python'), '-m', 'uvicorn', 'sim.game_server:app', '--host', '127.0.0.1', '--port', '8766'], env)
