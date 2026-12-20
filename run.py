#!/usr/bin/env python3
"""
SquirrelMap Application Launcher
Starts the FastAPI server on port 8766.
"""
import sys
import os
import uvicorn

def run_mcp_server():
    """`--mcp`: SquirrelMap's MCP server on stdio, which the chat's agents start to reach the mindmap.
    Lives here so the frozen build can serve it too. Nothing may print to stdout before it: that is the protocol."""
    import runpy
    # A --windowed Windows build has no sys.stdin/stdout, but the agent's pipes are still on fds 0 and 1
    if sys.stdin is None:
        sys.stdin = open(0, 'r', encoding='utf-8', closefd=False)
    if sys.stdout is None:
        sys.stdout = open(1, 'w', encoding='utf-8', closefd=False)
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    sys.path.insert(0, base)
    runpy.run_path(os.path.join(base, 'mcp', 'mindmap_mcp_server.py'), run_name='__main__')


def main():
    if '--mcp' in sys.argv[1:]:
        run_mcp_server()
        return
    if not getattr(sys, 'frozen', False):
        os.chdir(os.path.dirname(os.path.abspath(__file__)))
    
    port = int(os.environ.get('PORT', 8766))
    print('=' * 68)
    print('  🐿️ SQUIRRELMAP — 3D IDEA MINDMAP & AUTOMATIC SOURCING GRAPH')
    print(f'  🚀 Server running at: http://localhost:{port}')
    print('  🛒 Cross-Project Bill of Materials (BOM) & Similarity Engine Active')
    print('=' * 68)
    
    if getattr(sys, 'frozen', False):
        from backend.app import app
        uvicorn.run(app, host='127.0.0.1', port=port, reload=False, log_level='info')
    else:
        uvicorn.run('backend.app:app', host='0.0.0.0', port=port, reload=True)

if __name__ == '__main__':
    main()
