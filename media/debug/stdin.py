# Runs a solution with its input from a file, because the debugger has no setting for that.
import os
import runpy
import sys

os.dup2(os.open(os.environ['CODEFORCES_INPUT'], os.O_RDONLY), 0)
del sys.argv[0]
sys.path[0] = os.path.dirname(sys.argv[0])
runpy.run_path(sys.argv[0], run_name='__main__')
