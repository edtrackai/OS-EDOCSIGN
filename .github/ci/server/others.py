"""Looks all the time, as other users of this computer, at every process that runs in a container. Writes down what each of them could read.

others.py TARGET STOP NUMBER...: one process for each number, with no other group and no rights. Needs root to become them."""
import glob
import os
import re
import sys
import time

target, stop, numbers = sys.argv[1], sys.argv[2], [int(number) for number in sys.argv[3:]]
out = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
container = re.compile(r"docker[-/]([0-9a-f]{64})")


def environ(place):
    with open(place + "/environ", "rb") as file:
        return file.read()


def memory(place):
    with open(place + "/mem", "rb"):
        return True


def open_files(place):
    return [os.readlink(name) for name in glob.glob(place + "/fd/*")]


looks = {
    "environ": environ,
    "mem": memory,
    "root": lambda place: os.listdir(place + "/root/"),
    "cwd": lambda place: os.readlink(place + "/cwd"),
    "fd": open_files,
}


def look(number):
    os.setgroups([])
    os.setresgid(number, number, number)
    os.setresuid(number, number, number)
    known = set()
    while True:
        last = os.path.exists(stop)
        for place in glob.glob("/proc/[0-9]*"):
            try:
                with open(place + "/cgroup") as file:
                    where = container.search(file.read())
                with open(place + "/cmdline", "rb") as file:
                    words = file.read(300).replace(b"\0", b" ").replace(b"\n", b" ").decode("ascii", "replace")
            except OSError:
                continue
            if not where:
                continue
            found = ["seen"]
            for name, read in looks.items():
                try:
                    if read(place):
                        found.append(name)
                except OSError:
                    pass
            for name in found:
                line = f"{number} {name} {where[1][:12]} {words}\n"
                if line not in known:
                    known.add(line)
                    os.write(out, line.encode())
        if last:
            os._exit(0)
        time.sleep(0.02)


children = []
for number in numbers:
    child = os.fork()
    if child == 0:
        look(number)
    children.append(child)
broken = any(os.waitpid(child, 0)[1] for child in children)
with open(target + ".complete", "w") as file:
    file.write("broken" if broken else "good")
