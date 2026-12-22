"""Push a tested commit image and verify the digest served by GHCR."""
import re
import subprocess
import sys
import time


DELAYS = (10, 30, 60)
DIGEST = r"sha256:[0-9a-f]{64}"
TRANSIENT = re.compile(
    r"unknown blob|blob unknown|blob_unknown|unexpected EOF|connection reset by peer|"
    r"i/o timeout|TLS handshake timeout|context deadline exceeded|temporary failure in name resolution|"
    r"too many requests|service unavailable|bad gateway|gateway timeout|"
    r"\b(?:status(?: code)?|HTTP/\d(?:\.\d)?)\s*:?\s*(?:429|500|502|503|504)\b|"
    r"\b500 internal server error\b", re.I)
AUTH_ERROR = re.compile(r"unauthorized|denied|forbidden|authentication required|\b40[13]\b", re.I)


def docker(*args, reading=False):
    for attempt in range(len(DELAYS) + 1):
        try:
            result = subprocess.run(["docker", *args], stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, timeout=20 if reading else 120)
        except subprocess.TimeoutExpired as error:
            print(f"docker {args[0]} timed out after {error.timeout}s", file=sys.stderr)
        else:
            output = result.stdout
            print(output.rstrip(), file=sys.stderr, flush=True)
            if result.returncode == 0:
                return output
            # A new tag may not be visible immediately. Retry only the read in that case.
            retry = TRANSIENT.search(output) or (reading and re.search(
                r"manifest unknown|manifest_unknown|: not found\b", output, re.I))
            if not retry or AUTH_ERROR.search(output):
                raise RuntimeError(f"docker {args[0]} failed (exit {result.returncode})")
        if attempt == len(DELAYS):
            raise RuntimeError(f"docker {args[0]} failed after {attempt + 1} attempts")
        delay = DELAYS[attempt]
        print(f"::warning::Transient GHCR error. Retrying docker {args[0]} "
              f"in {delay}s ({attempt + 1}/{len(DELAYS)})", file=sys.stderr, flush=True)
        time.sleep(delay)


def publish(image):
    output = docker("push", image)
    tag = re.escape(image.rsplit(":", 1)[-1])
    pushed = re.search(rf"^{tag}: digest:\s+({DIGEST})(?:\s|$)", output, re.M)
    if not pushed:
        raise RuntimeError("Missing or invalid digest in docker push output")
    # Compare the registry manifest digest, not the local image config ID.
    remote = docker("buildx", "imagetools", "inspect", image, reading=True)
    actual = re.search(rf"^Digest:\s+({DIGEST})\s*$", remote, re.M)
    if not actual:
        raise RuntimeError("Missing or invalid registry digest")
    if actual[1] != pushed[1]:
        raise RuntimeError(f"GHCR digest mismatch: pushed {pushed[1]}, found {actual[1]}")
    return actual[1]


if __name__ == "__main__":
    try:
        print(publish(sys.argv[1]))
    except RuntimeError as error:
        sys.exit(str(error))
