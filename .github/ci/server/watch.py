"""Write down every command line and every line that Docker logs, until told to stop. Runs as root, because those logs belong to root."""
import glob
import os
import sys
import time

target, stop = sys.argv[1:]
known = set()
read = {}
with open(target, "wb", buffering=0) as out:
    os.chmod(target, 0o644)
    while True:
        last = os.path.exists(stop)
        for name in glob.glob("/proc/[0-9]*/cmdline"):
            try:
                with open(name, "rb") as file:
                    line = file.read().replace(b"\0", b" ").replace(b"\n", b" ")
            except OSError:
                continue
            if line not in known:
                known.add(line)
                out.write(b"process " + line + b"\n")
        for name in glob.glob("/var/lib/docker/containers/*/*.log*"):
            try:
                with open(name, "rb") as file:
                    file.seek(read.get(name, 0))
                    text = file.read()
            except OSError:
                continue
            read[name] = read.get(name, 0) + len(text)
            out.write(text)
        if last:
            break
        time.sleep(0.02)
open(target + ".complete", "w").close()
