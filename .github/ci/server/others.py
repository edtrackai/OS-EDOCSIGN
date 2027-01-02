"""Looks all the time, as other users of this computer, at every process that runs in a container. Writes down what each of them could read.

others.py TARGET STOP NUMBER...: one process for each number, with no other group and no rights. Needs root to become them.
A number with a "b" behind it has the right to open ports below 1024, as web servers of a system often do."""
import ctypes
import glob
import mmap
import os
import re
import struct
import sys
import time

target, stop, numbers = sys.argv[1], sys.argv[2], sys.argv[3:]
# The caller reads these files, and the other users cannot see the one that says stop. They share this byte instead.
os.umask(0o022)
ended = mmap.mmap(-1, 1)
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


def look(name):
    number = int(name.rstrip("b"))
    libc = ctypes.CDLL(None, use_errno=True)
    os.setgroups([])
    if name.endswith("b"):
        libc.prctl(8, 1, 0, 0, 0)  # PR_SET_KEEPCAPS
    os.setresgid(number, number, number)
    os.setresuid(number, number, number)
    if name.endswith("b"):
        only = 1 << 10  # CAP_NET_BIND_SERVICE
        if libc.capset(struct.pack("Ii", 0x20080522, 0), struct.pack("6I", only, only, 0, 0, 0, 0)):
            raise OSError(ctypes.get_errno(), "capset")
    known = set()
    while True:
        last = ended[0] == 1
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
            for what, read in looks.items():
                try:
                    if read(place):
                        found.append(what)
                except OSError:
                    pass
            for what in found:
                line = f"{name} {what} {where[1][:12]} {words}\n"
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
while not os.path.exists(stop):
    time.sleep(0.1)
ended[0] = 1
broken = any(os.waitpid(child, 0)[1] for child in children)
with open(target + ".complete", "w") as file:
    file.write("broken" if broken else "good")
