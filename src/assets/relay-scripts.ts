/**
 * ABOUTME: The self-run relay's scripts (spec 53 §7), run in a container of their own beside the agent's: relay.py,
 * which takes every TCP connection a routed container (the agent's, then the verifier's) makes on 80, 443 and the
 * agent's model endpoints' ports, whatever its destination, hands a TLS connection whose server name is a key's host
 * to mitmdump and passes every other through untouched, answers DNS, and takes the run's phase over a control socket;
 * and route.py, which a short-lived container sharing the routed container's network namespace runs to make the relay
 * its default route. The mitmdump addon that swaps, scrubs and records is `relay-addon.ts`'s.
 */
import { script } from './script';

/** Where the relay keeps its scripts, config (the keys' values among it), phase, CA and control socket: a tmpfs only the relay mounts. */
export const RELAY_ROOT = '/run/agentpicks-relay';

/** Where the relay container mounts the host directory it records live calls in, which no routed container mounts. */
export const RELAY_OUT = '/relay-out';

/** The file under `RELAY_OUT` live calls are appended to, one JSON line each. */
export const RELAY_CALLS_FILE = 'calls.jsonl';

/** The file under `RELAY_OUT` the relay writes once it serves, which proves the host directory takes its writes. */
export const RELAY_READY_FILE = 'ready';

/**
 * Connections to this documentation range (RFC 5737's TEST-NET-1) are accepted and closed at once: the route check
 * connects to it, so a completed connection proves the routed container reaches the relay by its default route.
 */
export const RELAY_PROBE_ADDRESS = '192.0.2.1';

/** The Python the relay and the route helper run: the image's pinned runtime. */
export const RELAY_PYTHON = '/opt/agent-picks/python/bin/python3';

/**
 * rtnetlink helpers, standard library only, since the image holds no `ip` or `iptables`: the interface with a MAC
 * address, a default route through a gateway, and a rule that delivers every packet arriving on one interface
 * locally, whatever its destination (table 100 holds a `local 0.0.0.0/0` route).
 */
const NETLINK_PY = script`import os, socket, struct

RTM_NEWROUTE, RTM_NEWRULE = 24, 32
NLM_F_REQUEST, NLM_F_ACK, NLM_F_REPLACE, NLM_F_CREATE = 1, 4, 0x100, 0x400
LOCAL_TABLE = 100


def _attr(kind, data):
    length = 4 + len(data)
    return struct.pack("HH", length, kind) + data + b"\0" * ((4 - length % 4) % 4)


def _netlink(kind, flags, body):
    s = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
    try:
        s.bind((0, 0))
        s.send(struct.pack("IHHII", 16 + len(body), kind, flags | NLM_F_REQUEST | NLM_F_ACK, 1, 0) + body)
        reply = s.recv(65536)
    finally:
        s.close()
    if struct.unpack("H", reply[4:6])[0] == 2:
        err = struct.unpack("i", reply[16:20])[0]
        if err:
            raise OSError(-err, os.strerror(-err))


def interface_with_mac(mac):
    for index, name in socket.if_nameindex():
        try:
            with open("/sys/class/net/%s/address" % name) as f:
                if f.read().strip().lower() == mac.lower():
                    return index, name
        except OSError:
            pass
    raise SystemExit("no interface has the address " + mac)


def default_route(mac, gateway):
    index, _ = interface_with_mac(mac)
    # rtmsg: AF_INET, /0, main table, static, universe scope, unicast.
    body = struct.pack("BBBBBBBBI", socket.AF_INET, 0, 0, 0, 254, 4, 0, 1, 0)
    body += _attr(5, socket.inet_aton(gateway)) + _attr(4, struct.pack("I", index))
    _netlink(RTM_NEWROUTE, NLM_F_CREATE | NLM_F_REPLACE, body)


def deliver_locally(mac):
    _, name = interface_with_mac(mac)
    lo = socket.if_nametoindex("lo")
    # rtmsg: AF_INET, /0, our table, static, host scope, local.
    route = struct.pack("BBBBBBBBI", socket.AF_INET, 0, 0, 0, LOCAL_TABLE, 4, 254, 2, 0) + _attr(4, struct.pack("I", lo))
    _netlink(RTM_NEWROUTE, NLM_F_CREATE | NLM_F_REPLACE, route)
    # fib_rule_hdr: AF_INET, to our table, for packets arriving on the interface.
    rule = struct.pack("BBBBBBBBI", socket.AF_INET, 0, 0, 0, LOCAL_TABLE, 0, 0, 1, 0)
    rule += _attr(3, name.encode() + b"\0") + _attr(6, struct.pack("I", LOCAL_TABLE))
    _netlink(RTM_NEWRULE, NLM_F_CREATE, rule)
`;

/**
 * `python3 -I -c <this> <mac> <gateway>`, run as root with NET_ADMIN in a container that shares the routed
 * container's network namespace: makes `gateway`, the relay, the default route of the interface with `mac`. The
 * routed container itself never holds NET_ADMIN, so it can't change the route back.
 */
export const ROUTE_PY = `${NETLINK_PY}
import sys
default_route(sys.argv[1], sys.argv[2])
`;

/**
 * `python3 -I relay.py serve`: routes every packet arriving on the internal network's interface to local sockets,
 * starts mitmdump on 127.0.0.1 with relay_addon.py, then listens on every configured port with IP_TRANSPARENT, so a
 * connection to any address reaches it with that address as its local one. A connection on 443 whose TLS server name
 * is a key's host goes to mitmdump by CONNECT; any other passes through to its destination untouched; one to the
 * relay itself, a loopback address or `RELAY_PROBE_ADDRESS` is closed. A key's connection mitmdump can't take is
 * recorded as `relay_unavailable`. DNS on the internal address, over UDP or TCP, is forwarded to the container's own
 * resolver, but an HTTPS record query (type 65) is answered empty, so no client gets an encrypted ClientHello config
 * that would hide a key's host; a key's host that doesn't resolve (no answer, or a failure or no-such-name answer to
 * an address query) is recorded as `dns_failed`, since no call to it can reach the relay to be recorded. Writes `ready`
 * under its output directory once it serves, or `failed` under its root, with why.
 *
 * `python3 -I relay.py control phase <setup|agent|check|stopped>`: sets the phase over the control socket and exits 0
 * on `ok`, which it answers once the phase file is replaced, so every request read after it is the new phase's, and
 * `mitm-down` instead once mitmdump has exited.
 */
export const RELAY_PY = [
  NETLINK_PY,
  `PROBE_ADDRESS = "${RELAY_PROBE_ADDRESS}"\nREADY_FILE = "${RELAY_READY_FILE}"`,
  script`import asyncio, fcntl, ipaddress, json, subprocess, sys, time

ROOT = "/run/agentpicks-relay"
CONTROL = ROOT + "/control.sock"
PHASES = ("setup", "agent", "check", "stopped")


def control(command):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(30)
    try:
        s.connect(CONTROL)
        s.sendall((" ".join(command) + "\n").encode())
        reply = s.recv(100).decode().strip()
    finally:
        s.close()
    print(reply)
    return 0 if reply == "ok" else 1


if len(sys.argv) > 1 and sys.argv[1] == "control":
    sys.exit(control(sys.argv[2:]))

CONF = json.load(open(ROOT + "/config.json"))
KEY_HOSTS = {host for key in CONF["keys"] for host in key["hosts"]}
PROBE = ipaddress.ip_address(PROBE_ADDRESS)
OWN = set()
mitm = None
front_written = 0


def now():
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".%03dZ" % int((t % 1) * 1000)


def phase():
    try:
        with open(ROOT + "/phase") as f:
            return f.read().strip()
    except OSError:
        return "setup"


def set_phase(name):
    with open(ROOT + "/phase.tmp", "w") as f:
        f.write(name)
    os.replace(ROOT + "/phase.tmp", ROOT + "/phase")


def record_failure(host, reason):
    """Records the relay's own failure to carry a call to a key's host, in the agent's or the check's phase."""
    global front_written
    current = phase()
    if current not in ("agent", "check") or front_written >= 1000:
        return
    front_written += 1
    line = {"phase": current, "method": None, "host": host, "path": None, "status": None,
            "relayError": reason, "keyAdded": False, "at": now()}
    fd = os.open(CONF["calls"], os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, (json.dumps(line) + "\n").encode())
    finally:
        os.close(fd)


def own_addresses():
    found = set()
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    for _, name in socket.if_nameindex():
        try:
            packed = fcntl.ioctl(probe.fileno(), 0x8915, struct.pack("256s", name.encode()[:15]))
            found.add(socket.inet_ntoa(packed[20:24]))
        except OSError:
            pass
    probe.close()
    return found


def server_name(data):
    """The SNI of a TLS ClientHello held in data, lower-cased; None when data holds none."""
    try:
        handshake = b""
        at = 0
        while at + 5 <= len(data) and data[at] == 22:
            size = int.from_bytes(data[at + 3:at + 5], "big")
            handshake += data[at + 5:at + 5 + size]
            at += 5 + size
        if len(handshake) < 4 or handshake[0] != 1:
            return None
        hello = handshake[4:4 + int.from_bytes(handshake[1:4], "big")]
        i = 34
        i += 1 + hello[i]
        i += 2 + int.from_bytes(hello[i:i + 2], "big")
        i += 1 + hello[i]
        end = i + 2 + int.from_bytes(hello[i:i + 2], "big")
        i += 2
        while i + 4 <= end:
            kind = int.from_bytes(hello[i:i + 2], "big")
            size = int.from_bytes(hello[i + 2:i + 4], "big")
            if kind == 0:
                names = hello[i + 4:i + 4 + size]
                j = 2
                while j + 3 <= len(names):
                    length = int.from_bytes(names[j + 1:j + 3], "big")
                    if names[j] == 0:
                        return names[j + 3:j + 3 + length].decode("ascii").lower().rstrip(".")
                    j += 3 + length
                return None
            i += 4 + size
    except (IndexError, UnicodeDecodeError):
        return None
    return None


def hello_needs(data):
    """How many more bytes complete the ClientHello data starts with: 0 once it is whole, or when data isn't one."""
    if data and data[0] != 22:
        return 0
    at, handshake = 0, b""
    while True:
        if len(data) < at + 5:
            return at + 5 - len(data)
        if data[at] != 22:
            return 0
        size = int.from_bytes(data[at + 3:at + 5], "big")
        if len(data) < at + 5 + size:
            return at + 5 + size - len(data)
        handshake += data[at + 5:at + 5 + size]
        at += 5 + size
        if len(handshake) >= 4 and len(handshake) >= 4 + int.from_bytes(handshake[1:4], "big"):
            return 0


async def read_hello(reader):
    """The ClientHello a connection starts with, read whole; whatever came first when it starts otherwise."""
    data = b""
    try:
        while len(data) < 65536:
            need = hello_needs(data)
            if need == 0:
                break
            chunk = await asyncio.wait_for(reader.read(need), 15)
            if not chunk:
                break
            data += chunk
    except asyncio.TimeoutError:
        pass
    return data


async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
        if writer.can_write_eof():
            writer.write_eof()
    except (ConnectionError, OSError):
        pass


async def splice(reader, writer, first, upstream_reader, upstream_writer):
    upstream_writer.write(first)
    try:
        await upstream_writer.drain()
        await asyncio.gather(pipe(reader, upstream_writer), pipe(upstream_reader, writer))
    finally:
        upstream_writer.close()


async def to_mitm(reader, writer, first, host):
    try:
        upstream_reader, upstream_writer = await asyncio.wait_for(
            asyncio.open_connection("127.0.0.1", CONF["mitmPort"]), 10)
        upstream_writer.write(("CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\n\r\n" % (host, host)).encode())
        head = await asyncio.wait_for(upstream_reader.readuntil(b"\r\n\r\n"), 10)
        if head.split(b" ", 2)[1:2] != [b"200"]:
            upstream_writer.close()
            raise ConnectionError("mitmdump refused the connection")
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
        record_failure(host, "relay_unavailable")
        return
    await splice(reader, writer, first, upstream_reader, upstream_writer)


async def handle(reader, writer):
    try:
        address, port = writer.get_extra_info("sockname")[:2]
        target = ipaddress.ip_address(address)
        if target == PROBE or target.is_loopback or address in OWN:
            return
        first = b""
        if port == 443:
            first = await read_hello(reader)
            host = server_name(first)
            if host in KEY_HOSTS:
                await to_mitm(reader, writer, first, host)
                return
        try:
            upstream_reader, upstream_writer = await asyncio.wait_for(asyncio.open_connection(address, port), 30)
        except (OSError, asyncio.TimeoutError):
            return
        await splice(reader, writer, first, upstream_reader, upstream_writer)
    except Exception:
        pass
    finally:
        writer.close()


def listener(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.setsockopt(socket.SOL_IP, socket.IP_TRANSPARENT, 1)
    s.bind(("0.0.0.0", port))
    s.listen(512)
    s.setblocking(False)
    return s


def resolver():
    with open("/etc/resolv.conf") as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 2 and parts[0] == "nameserver":
                return parts[1]
    return "127.0.0.11"


UPSTREAM_DNS = resolver()


def question(data):
    """(name, type, end) of a DNS message's single question, the name lower-cased without its final dot; None when it
    has no single question that parses."""
    try:
        if len(data) < 12 or int.from_bytes(data[4:6], "big") != 1:
            return None
        labels, i = [], 12
        while data[i] != 0:
            labels.append(data[i + 1:i + 1 + data[i]].decode("ascii"))
            i += 1 + data[i]
        end = i + 5
        if end > len(data):
            return None
        return ".".join(labels).lower(), int.from_bytes(data[i + 1:i + 3], "big"), end
    except (IndexError, UnicodeDecodeError):
        return None


def https_record_query(data):
    """The empty answer to a query for an HTTPS record (type 65); None for any other query."""
    asked = question(data)
    if not asked or asked[1] != 65:
        return None
    flags = 0x8080 | (int.from_bytes(data[2:4], "big") & 0x0100)
    return data[:2] + flags.to_bytes(2, "big") + b"\x00\x01\x00\x00\x00\x00\x00\x00" + data[12:asked[2]]


def key_host_address_query(data):
    """The key's host an address query (A or AAAA) asks for; None for any other query."""
    asked = question(data)
    return asked[0] if asked and asked[0] in KEY_HOSTS and asked[1] in (1, 28) else None


def check_answer(host, answer):
    """Records a key's host the resolver failed (SERVFAIL, REFUSED) or found no such name for."""
    if host and len(answer) >= 4 and answer[3] & 0x0F in (2, 3, 5):
        record_failure(host, "dns_failed")


class Dns(asyncio.DatagramProtocol):
    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, client):
        asyncio.ensure_future(self.answer(data, client))

    async def answer(self, data, client):
        empty = https_record_query(data)
        if empty is not None:
            self.transport.sendto(empty, client)
            return
        loop = asyncio.get_running_loop()
        reply = loop.create_future()

        class Upstream(asyncio.DatagramProtocol):
            def datagram_received(self, answer, _):
                if not reply.done():
                    reply.set_result(answer)

            def error_received(self, error):
                if not reply.done():
                    reply.set_exception(error)

        host = key_host_address_query(data)
        transport = None
        try:
            transport, _ = await loop.create_datagram_endpoint(Upstream, remote_addr=(UPSTREAM_DNS, 53))
            transport.sendto(data)
            answer = await asyncio.wait_for(reply, 5)
            check_answer(host, answer)
            self.transport.sendto(answer, client)
        except (OSError, asyncio.TimeoutError):
            if host:
                record_failure(host, "dns_failed")
        finally:
            if transport:
                transport.close()


async def dns_tcp(reader, writer):
    """DNS over TCP, one length-prefixed query at a time, each forwarded on one connection to the resolver."""
    upstream_writer = None
    host = None
    try:
        upstream_reader, upstream_writer = await asyncio.wait_for(asyncio.open_connection(UPSTREAM_DNS, 53), 5)
        while True:
            try:
                size = await asyncio.wait_for(reader.readexactly(2), 30)
            except asyncio.IncompleteReadError:
                break
            query = await asyncio.wait_for(reader.readexactly(int.from_bytes(size, "big")), 10)
            host = key_host_address_query(query)
            upstream_writer.write(size + query)
            await upstream_writer.drain()
            length = await asyncio.wait_for(upstream_reader.readexactly(2), 5)
            answer = await asyncio.wait_for(upstream_reader.readexactly(int.from_bytes(length, "big")), 5)
            check_answer(host, answer)
            writer.write(length + answer)
            await writer.drain()
            host = None
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError):
        if host:
            record_failure(host, "dns_failed")
    finally:
        if upstream_writer:
            upstream_writer.close()
        writer.close()


async def on_control(reader, writer):
    try:
        words = (await reader.readline()).decode().split()
        reply = "error"
        if words[:1] == ["phase"] and len(words) == 2 and words[1] in PHASES:
            set_phase(words[1])
            reply = "ok" if mitm.poll() is None else "mitm-down"
        writer.write((reply + "\n").encode())
        await writer.drain()
    finally:
        writer.close()


def fail(reason):
    with open(ROOT + "/failed", "w") as f:
        f.write(reason)
    sys.exit(1)


async def serve():
    global mitm
    deliver_locally(CONF["internalMac"])
    set_phase("setup")
    with open(ROOT + "/upstream-ca.pem", "w") as out:
        with open("/etc/pki/tls/certs/ca-bundle.crt") as system:
            out.write(system.read())
        out.write("\n" + CONF.get("extraCa", ""))
    log = open(ROOT + "/mitm.log", "w")
    mitm = subprocess.Popen([
        "/opt/agent-picks/bin/mitmdump", "--mode", "regular@127.0.0.1:%d" % CONF["mitmPort"],
        "--set", "confdir=" + ROOT + "/mitm", "--set", "connection_strategy=lazy",
        "--set", "ssl_verify_upstream_trusted_ca=" + ROOT + "/upstream-ca.pem",
        "--set", "body_size_limit=64m", "--set", "termlog_verbosity=warn", "-s", ROOT + "/relay_addon.py",
    ], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    for _ in range(120):
        if mitm.poll() is not None:
            fail("mitmdump exited")
        try:
            socket.create_connection(("127.0.0.1", CONF["mitmPort"]), 1).close()
            if os.path.exists(ROOT + "/mitm/mitmproxy-ca-cert.pem") and os.path.exists(ROOT + "/addon-ready"):
                break
        except OSError:
            pass
        await asyncio.sleep(0.25)
    else:
        fail("mitmdump didn't start")
    OWN.update(own_addresses())
    servers = [await asyncio.start_server(handle, sock=listener(port)) for port in CONF["ports"]]
    servers.append(await asyncio.start_server(dns_tcp, CONF["internalIp"], 53))
    servers.append(await asyncio.start_unix_server(on_control, CONTROL))
    await asyncio.get_running_loop().create_datagram_endpoint(Dns, local_addr=(CONF["internalIp"], 53))
    with open(os.path.join(os.path.dirname(CONF["calls"]), READY_FILE), "w") as f:
        f.write("ok")
    await asyncio.Event().wait()


if __name__ == "__main__":
    try:
        asyncio.run(serve())
    except SystemExit:
        raise
    except BaseException as error:
        fail(type(error).__name__ + ": " + str(error)[:300])
`,
].join('\n');
