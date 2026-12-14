"""Private JSON-line adapter for the Wallet test and the jCardSim APDU gateway."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

WALLET = Path(__file__).resolve().parents[1]
STATION = WALLET.parent / "ipi-pokedex"
JAR = WALLET.parent / "ipi-nft-pokedex/tools/nft-test/jcardsim.jar"

sys.path.insert(0, str(WALLET / "electron"))
from card_bridge import CONTACTS_ACTIONS, ContactsError, contacts_exchange, validate_contacts_arguments


class Simulator:
    """The gateway installs and selects only the contacts applet. Never use PC/SC."""

    def __init__(self, process):
        self.process = process

    def transmit(self, command):
        self.process.stdin.write(bytes(command).hex().encode("ascii") + b"\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline(518)
        if not re.fullmatch(rb"(?:[a-fA-F0-9]{2}){2,258}\n", line):
            raise RuntimeError("Invalid simulator response")
        response = bytes.fromhex(line.decode("ascii"))
        return list(response[:-2]), response[-2], response[-1]


def exchange(simulator, line):
    request = json.loads(line)
    if not isinstance(request, list) or not request or not all(isinstance(v, str) for v in request):
        raise ValueError("Invalid simulator request")
    action, *arguments = request
    if action not in CONTACTS_ACTIONS:
        raise ValueError("Unsupported simulator request")
    validate_contacts_arguments(action, arguments)
    try:
        result = contacts_exchange(simulator, action, arguments, contactless=False)
    except ContactsError as error:
        # A wrong credential is an expected negative test. Treat every other
        # protocol or transport error as fatal, including a partial list.
        if not str(error).startswith("Card contacts authentication failed ("):
            raise
        return {"error": str(error)}
    return {"result": result}


def main():
    environment = os.environ.copy()
    environment.setdefault("JCARDSIM_JAR", str(JAR))
    command = ["bash", "-ec", "source .station-assets/activate.sh && exec optional/contacts/test.sh --gateway"]
    with subprocess.Popen(command, cwd=STATION, env=environment, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as gateway:
        simulator = Simulator(gateway)
        while line := sys.stdin.buffer.readline(8193):
            if len(line) > 8192 or not line.endswith(b"\n"):
                raise ValueError("Malformed simulator input")
            print(json.dumps(exchange(simulator, line), separators=(",", ":")), flush=True)
        gateway.stdin.close()
        if gateway.wait(timeout=10) != 0:
            raise RuntimeError("Simulator exited unsuccessfully")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Never include APDU contents, credentials or contact data in diagnostics.
        sys.exit("Contacts simulator gateway failed")
