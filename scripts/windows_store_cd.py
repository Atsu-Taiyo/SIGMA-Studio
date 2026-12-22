#!/usr/bin/env python3
"""CD submission with one automatic retry after an unexplained CommitFailed.

0.2026.977 and 0.2026.1012 each failed their first commit with only InvalidState.
The same package was accepted after the draft was deleted and a new one made,
about 2 hours (1012) and 6.5 hours (977) after the failure. The cause is unknown,
so CD retries only that exact shape, once per version, and only for drafts it
recorded itself.

Records are GitHub Actions artifacts uploaded by this workflow on main. Their
names and contents are public, so the Store submission ID appears only as an
HMAC with the client secret. Records are never trusted unless the producing run
is this workflow on main in this repository.
"""

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import zipfile

import windows_store as store


CD_WORKFLOW = ".github/workflows/windows-store-cd.yml"
CD_EVENTS = {"schedule", "workflow_dispatch"}
# Shortest observed failure-to-accepted interval (0.2026.1012, ~1h55m). An
# immediate retry was never tried, so CD waits at least this long.
RETRY_DELAY = timedelta(hours=2)
RECORD_FILE = "record.json"
MAX_RECORD_BYTES = 4096

# Fixed labels only. The provider "details" text is matched locally and never
# printed: Microsoft documents it only as "a message with more details".
FAILURE_KINDS = (
    ("api-hidden-validation", re.compile(
        r"(?:can ?not|can't|unable to) be (?:shown|displayed|returned)"
        r"|not (?:available|shown|displayed|supported) (?:through|via|in|by) the (?:submission )?api"
        r"|(?:see|view|review) (?:the )?(?:details|errors|issues) in partner center", re.I)),
    ("agreement", re.compile(r"agreement|accept (?:the )?(?:latest |updated |new )?(?:terms|polic)", re.I)),
    ("overlap", re.compile(r"another submission|already (?:in progress|pending|exists)|in progress"
                           r"|conflict|concurrent", re.I)),
    ("package-validation", re.compile(r"package\w*\W+(?:\w+\W+){0,4}?(?:validat|invalid)"
                                      r"|validat\w*\W+(?:\w+\W+){0,4}?package", re.I)),
    ("unsupported-feature", re.compile(r"not (?:currently )?supported by the (?:microsoft store )?submission api"
                                       r"|use partner center", re.I)),
    ("transient-service", re.compile(r"internal (?:server |service )?error|try again|temporar|timed? ?out", re.I)),
)
CORRELATION = re.compile(r"correlation[ _-]?id|request[ _-]?id|activity[ _-]?id|ms-cv|tracking[ _-]?id", re.I)


def fingerprint(env, submission_id):
    key = store.require(env, "WINDOWS_STORE_CLIENT_SECRET").encode()
    message = f"sigma-store-cd-submission:{store.numeric_id(submission_id)}".encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()[:24]


def created_name(tag, fp):
    return f"windows-store-cd-created-{tag}-{fp}"


def retry_name(tag):
    return f"windows-store-cd-retry-{tag}"


def utc(value):
    try:
        if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", value):
            raise ValueError()
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        raise store.StoreError("GitHub returned an invalid record time.") from None


def github_bytes(args):
    result = subprocess.run(["gh", *args], capture_output=True, check=False)
    if result.returncode:
        raise store.StoreError("GitHub record lookup failed; output is intentionally withheld.")
    return result.stdout


class Records:
    """Read CD records. Only artifacts from this workflow on main count."""

    def __init__(self, env, *, gh=None, gh_bytes=None):
        self.repository = store.require(env, "GITHUB_REPOSITORY", r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
        self.gh = gh or store.github_json
        self.gh_bytes = gh_bytes or github_bytes

    def trusted(self, artifact):
        run_id = (artifact.get("workflow_run") or {}).get("id")
        if not isinstance(run_id, int) or run_id <= 0:
            return False
        run = self.gh(["api", f"repos/{self.repository}/actions/runs/{run_id}"])
        return (run.get("path") == CD_WORKFLOW and run.get("head_branch") == "main"
                and run.get("event") in CD_EVENTS
                and (run.get("repository") or {}).get("full_name") == self.repository
                and (run.get("head_repository") or {}).get("full_name") == self.repository)

    def find(self, name):
        result = self.gh(["api", f"repos/{self.repository}/actions/artifacts?name={name}&per_page=100"])
        artifacts = result.get("artifacts")
        if not isinstance(artifacts, list):
            raise store.StoreError("GitHub returned an invalid artifact list.")
        return [item for item in artifacts if isinstance(item, dict) and item.get("name") == name
                and self.trusted(item)]

    def created(self, tag, fp):
        return bool(self.find(created_name(tag, fp)))

    def retry(self, tag):
        """None if no retry was used. Otherwise its time and, when readable, the submission HMAC."""
        found = self.find(retry_name(tag))
        if not found:
            return None
        at = min(utc(item.get("created_at")) for item in found)
        if len(found) != 1 or found[0].get("expired") is not False:
            return {"fp": None, "at": at}
        try:
            data = self.gh_bytes(["api", f"repos/{self.repository}/actions/artifacts/{int(found[0]['id'])}/zip"])
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                entries = archive.infolist()
                if [entry.filename for entry in entries] != [RECORD_FILE] or entries[0].file_size > MAX_RECORD_BYTES:
                    raise ValueError()
                record = json.loads(archive.read(RECORD_FILE))
            fp = record.get("submission")
            if record.get("kind") != "retry" or record.get("tag") != tag or not re.fullmatch(r"[0-9a-f]{24}", fp or ""):
                raise ValueError()
        except Exception:
            return {"fp": None, "at": at}
        return {"fp": fp, "at": at}


def classify(status):
    """Public summary of a status: fixed category names and counts only."""
    details = status.get("statusDetails") or {}
    items = [item for key in ("errors", "warnings") for item in (details.get(key) or [])
             if isinstance(item, dict)]
    texts = [item.get("details") for item in items if isinstance(item.get("details"), str)]
    kinds = [name for name, pattern in FAILURE_KINDS if any(pattern.search(text) for text in texts)]
    if texts and not kinds:
        kinds = ["unclassified"]
    correlation = any(CORRELATION.search(text) for text in texts)
    reports = details.get("certificationReports")
    return {"kinds": kinds, "correlation": correlation,
            "reports": len(reports) if isinstance(reports, list) else 0}


def report_failure(summary):
    known = {name for name, _ in FAILURE_KINDS} | {"unclassified"}
    if any(kind not in known for kind in summary["kinds"]):
        raise store.StoreError("Unexpected failure category.")
    line = (f"Microsoft Store failure details: categories={','.join(summary['kinds']) or 'none'}; "
            f"correlation ID {'present (read it in Partner Center)' if summary['correlation'] else 'absent'}; "
            f"certification reports={int(summary['reports'])}. Provider text is withheld.")
    print(line, flush=True)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as output:
            output.write(line + "\n\n")


def expected_package(tag):
    version = f"{tag[1:]}.0"
    store.version_tuple(version, uploading=True)
    return f"Sigma-Studio-Store-{tag[1:]}-x64.appx", version


def eligible_retry(client, env, tag, records):
    """GET only. None when nothing is pending; raises unless every retry condition holds."""
    app = store.checked_application(client, env)
    pending = (app.get("pendingApplicationSubmission") or {}).get("id")
    if not pending:
        return None
    submission_id = store.numeric_id(pending)
    status = client.call(f"/submissions/{submission_id}/status")
    state = status.get("status")
    if state not in store.STATES:
        raise store.StoreError("Store returned an unknown status; inspect Partner Center privately.")
    if state != "CommitFailed":
        raise store.StoreError("Only a CommitFailed draft can be discarded automatically; nothing was deleted.")
    details = status.get("statusDetails") or {}
    errors = details.get("errors")
    warnings = details.get("warnings") or []
    if not isinstance(errors, list) or not isinstance(warnings, list):
        raise store.StoreError("Store returned unreadable status details; nothing was deleted.")
    store.report_status(state, errors, warnings)
    report_failure(classify(status))
    if store.detail_codes(errors) != ["InvalidState"]:
        raise store.StoreError("The failure is not InvalidState alone; automatic retry is limited to that case. "
                               "Nothing was deleted.")
    fp = fingerprint(env, submission_id)
    if not records.created(tag, fp):
        raise store.StoreError("The draft was not created by this CD workflow for this version; nothing was deleted.")
    file_name, version = expected_package(tag)
    packages = client.call(f"/submissions/{submission_id}").get("applicationPackages")
    if not isinstance(packages, list):
        raise store.StoreError("The draft package list is unreadable; nothing was deleted.")
    active = [item for item in packages if isinstance(item, dict) and item.get("fileStatus") != "PendingDelete"]
    if (len(active) != 1 or active[0].get("fileName") != file_name
            or active[0].get("version") not in (None, "", version)):
        raise store.StoreError("The draft is not for the version being released; nothing was deleted.")
    retry = records.retry(tag)
    if retry and retry["fp"] != fp:
        raise store.StoreError("This version already used its one automatic retry and failed again. "
                               "Inspect Partner Center privately; nothing was deleted.")
    return {"id": submission_id, "fp": fp, "recorded": retry is not None}


def retry_wait(records, tag, now):
    """Return the time before which CD must not submit this version again, if any."""
    retry = records.retry(tag)
    if retry and now < retry["at"] + RETRY_DELAY:
        return retry["at"] + RETRY_DELAY
    return None


def write_output(env, values):
    with open(store.require(env, "GITHUB_OUTPUT"), "a", encoding="utf-8") as output:
        for key, value in values.items():
            output.write(f"{key}={value}\n")


def write_record(directory, record):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    (directory / RECORD_FILE).write_text(json.dumps(record, sort_keys=True), encoding="ascii")


def wait_listed(check, *, sleep=time.sleep, tries=6):
    for attempt in range(tries):
        if check():
            return True
        if attempt + 1 < tries:
            sleep(10)
    return False


def create(client, env, path, state):
    """Make the API draft and stage its public record. The commit happens in a later step."""
    tag = store.require(env, "STORE_RELEASE_TAG", r"v\d+\.\d+\.\d+")
    store.check_submittable(client, env, path)
    state = Path(state)
    state.mkdir(parents=True, exist_ok=False, mode=0o700)
    try:
        draft = client.call("/submissions", method="POST")
        submission_id = store.numeric_id(draft.get("id"))
    except Exception:
        raise store.StoreError(store.UNCONFIRMED_COMMIT) from None
    (state / "submission").write_text(submission_id, encoding="ascii")
    fp = fingerprint(env, submission_id)
    write_record(state / "record", {"kind": "created", "tag": tag, "submission": fp})
    write_output(env, {"record_name": created_name(tag, fp), "record_path": str(state / "record")})
    store.report("PendingCommit", message="API draft created; its record is uploaded before any commit.")


def complete(client, env, path, state, records, *, sleep=time.sleep, transport=store.request, polls=40):
    """Commit only a recorded draft. CommitFailed is handed to the recovery steps."""
    tag = store.require(env, "STORE_RELEASE_TAG", r"v\d+\.\d+\.\d+")
    submission_id = store.numeric_id((Path(state) / "submission").read_text(encoding="ascii").strip())
    fp = fingerprint(env, submission_id)
    if not wait_listed(lambda: records.created(tag, fp), sleep=sleep):
        raise store.StoreError("The draft record is not visible; it was not committed. Inspect Partner Center privately.")
    package = store.package_details(path, env)
    mode = env.get("STORE_PUBLISH_MODE", "Manual")
    if mode not in {"Manual", "Immediate"}:
        raise store.StoreError("Invalid publication mode.")
    app = store.checked_application(client, env)
    if (app.get("pendingApplicationSubmission") or {}).get("id") != submission_id:
        raise store.StoreError("The pending submission is not the recorded draft; nothing was committed.")
    previous = client.call(f"/submissions/{store.numeric_id((app.get('lastPublishedApplicationSubmission') or {}).get('id'))}")
    if previous.get("status") != "Published" or not isinstance(previous.get("applicationPackages"), list):
        raise store.StoreError("The previous submission is not published.")
    with tempfile.TemporaryDirectory(prefix="sigma-store-") as directory:
        archive_path = store.write_archive(path, package, directory)
        try:
            draft = client.call(f"/submissions/{submission_id}")
            store.upload_and_commit(client, env, submission_id, draft, package, previous, mode, archive_path, transport)
        except Exception:
            raise store.StoreError(store.UNCONFIRMED_COMMIT) from None
    state_name = store.wait_for_commit(client, submission_id, sleep=sleep, polls=polls, allow_commit_failed=True)
    write_output(env, {"commit_failed": "true" if state_name == "CommitFailed" else "false"})
    return state_name


def check(client, env, state, records):
    """Recovery step 1 (GET only): stage the retry record if this is the first retry."""
    tag = store.require(env, "STORE_RELEASE_TAG", r"v\d+\.\d+\.\d+")
    candidate = eligible_retry(client, env, tag, records)
    if not candidate:
        store.report("NoSubmission", message="No pending submission; nothing to discard.")
        write_output(env, {"discard": "false", "upload": "false"})
        return None
    if not candidate["recorded"]:
        write_record(Path(state) / "retry", {"kind": "retry", "tag": tag, "submission": candidate["fp"]})
    write_output(env, {"discard": "true", "upload": "false" if candidate["recorded"] else "true",
                       "record_name": retry_name(tag), "record_path": str(Path(state) / "retry")})
    return candidate


def discard(client, env, records, *, sleep=time.sleep, now=None):
    """Recovery step 2: delete only after the retry record for this exact draft is visible."""
    tag = store.require(env, "STORE_RELEASE_TAG", r"v\d+\.\d+\.\d+")
    if not wait_listed(lambda: (records.retry(tag) or {}).get("at") is not None, sleep=sleep):
        raise store.StoreError("The retry record is not visible; nothing was deleted.")
    candidate = eligible_retry(client, env, tag, records)
    if not candidate:
        store.report("NoSubmission", message="No pending submission; nothing was deleted.")
        return None
    if not candidate["recorded"]:
        raise store.StoreError("The retry record does not match this draft; nothing was deleted.")
    client.call(f"/submissions/{candidate['id']}", method="DELETE", expect_json=False)
    if (store.checked_application(client, env).get("pendingApplicationSubmission") or {}).get("id"):
        raise store.StoreError("A pending submission is still present after deletion; inspect Partner Center privately.")
    after = records.retry(tag)["at"] + RETRY_DELAY
    store.report("Discarded", message=f"The CommitFailed draft was deleted. CD submits this version once more "
                 f"on its first hourly run after {after:%Y-%m-%d %H:%M} UTC.")
    return candidate


def main():
    env = os.environ
    if env.get("GITHUB_REF") != "refs/heads/main" or env.get("GITHUB_EVENT_NAME") not in CD_EVENTS:
        raise store.StoreError("CD submission must run on main via dispatch or schedule.")
    action, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    client = store.StoreClient(env)
    if action == "create" and len(args) == 2:
        create(client, env, Path(args[0]), Path(args[1]))
    elif action == "complete" and len(args) == 2:
        complete(client, env, Path(args[0]), Path(args[1]), Records(env))
    elif action == "check" and len(args) == 1:
        check(client, env, Path(args[0]), Records(env))
    elif action == "discard" and not args:
        discard(client, env, Records(env))
    else:
        raise store.StoreError("Usage: windows_store_cd.py create <appx> <state>|complete <appx> <state>"
                               "|check <state>|discard")


if __name__ == "__main__":
    try:
        main()
    except store.StoreError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Store CD operation failed; diagnostic payloads are intentionally withheld.", file=sys.stderr)
        sys.exit(1)
