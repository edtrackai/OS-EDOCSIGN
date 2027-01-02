"""Run a command in a terminal and type the answers from a file: lines with a part of the question, a tab and the answer."""
import os
import pty
import sys

pairs = [line.rstrip("\n").split("\t", 1) for line in open(sys.argv[1], encoding="utf8")]
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
seen = ""
while True:
    try:
        data = os.read(terminal, 4096)
    except OSError:
        break
    if not data:
        break
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
    seen += data.decode("utf8", "replace")
    if pairs and pairs[0][0] in seen:
        seen = ""
        os.write(terminal, (pairs.pop(0)[1] + "\n").encode("utf8"))
status = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
if pairs:
    sys.exit("This was never asked: " + pairs[0][0])
sys.exit(status)
