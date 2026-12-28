"""Read one app directory via a private, systemd-activated Unix socket."""
import http.client
import os
import sys
from urllib.parse import parse_qs, urlencode, urlsplit


def directory():
    request = sys.stdin.buffer.readline(4096).decode("ascii").split()
    if len(request) != 3 or request[0] != "GET":
        return None
    for _ in range(32):
        if sys.stdin.buffer.readline(4096) == b"\r\n":
            break
    else:
        return None
    url = urlsplit(request[1])
    fields = parse_qs(url.query, max_num_fields=2)
    if url.path != "/apps" or set(fields) != {"tenant", "subject"}:
        return None
    token = os.environ["ID_INTERNAL_TOKEN"].strip()
    connection = http.client.HTTPConnection("127.0.0.1", 8792, timeout=3)
    try:
        connection.request("GET", "/_internal/apps?" + urlencode(fields, doseq=True),
                           headers={"Authorization": "Bearer " + token})
        response = connection.getresponse()
        if response.status == 200:
            return response.read(1024 * 1024 + 1)
    finally:
        connection.close()
    return None


if __name__ == "__main__":
    try:
        result = directory()
    except (KeyError, OSError, ValueError, http.client.HTTPException):
        result = None
    if result is None:
        sys.stdout.buffer.write(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
    else:
        sys.stdout.buffer.write(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" + result)
