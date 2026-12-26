"""CD retry tests. Fake Store and GitHub only; no credentials or network."""

from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import windows_store as store
import windows_store_cd as cd
import windows_store_release as release
from windows_store_test import ENV, FakeClient, PRIVATE_URL

TAG = "v1.2.3"
NOW = datetime(2026, 12, 22, 4, 4, tzinfo=timezone.utc)
PRIVATE_DETAIL = "private-provider-text correlationId 0f8fad5b-d9cb-469f-a165-70867728950e"


class CDClient(FakeClient):
    """A pending API draft whose commit failed with InvalidState only."""

    def __init__(self, status=None, packages=None, states=None, pending="2"):
        super().__init__(states)
        self.pending = pending
        self.app["pendingApplicationSubmission"] = {"id": pending}
        self.status = status if status is not None else {"status": "CommitFailed", "statusDetails": {
            "errors": [{"code": "InvalidState", "details": PRIVATE_DETAIL}],
            "warnings": [{"code": "Other", "details": "private-warning"}]}}
        self.packages = packages if packages is not None else [
            {"fileName": "old.appx", "fileStatus": "PendingDelete", "version": "1.2.2.0"},
            {"fileName": "Sigma-Studio-Store-1.2.3-x64.appx", "fileStatus": "Uploaded", "version": "1.2.3.0"}]
        self.deleted = []

    def call(self, suffix="", *, method="GET", data=None, expect_json=True):
        if suffix == f"/submissions/{self.pending}/status" and self.status is not None:
            self.calls.append((method, suffix))
            return json.loads(json.dumps(self.status))
        if suffix == f"/submissions/{self.pending}" and method == "GET" and "pendingApplicationSubmission" in self.app:
            self.calls.append((method, suffix))
            return {**self.previous, "id": "2", "status": "PendingCommit", "fileUploadUrl": PRIVATE_URL,
                    "applicationPackages": self.packages}
        if method == "DELETE":
            self.deleted.append(suffix)
        return super().call(suffix, method=method, data=data, expect_json=expect_json)


class FakeRecords:
    def __init__(self, created=(), retry=None):
        self.created_names = set(created)
        self.retry_record = retry
        self.retry_reads = 0

    def created(self, tag, fp):
        return cd.created_name(tag, fp) in self.created_names

    def retry(self, tag):
        self.retry_reads += 1
        return self.retry_record


def ours(env=ENV, submission="2"):
    return cd.created_name(TAG, cd.fingerprint(env, submission))


class Base(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.outputs = Path(self.temp.name) / "outputs"
        self.env = {**ENV, "STORE_RELEASE_TAG": TAG, "GITHUB_OUTPUT": str(self.outputs),
                    "GITHUB_REPOSITORY": "owner/repo", "GITHUB_REF": "refs/heads/main",
                    "GITHUB_EVENT_NAME": "schedule"}
        self.log = io.StringIO()
        self.enterContext(redirect_stdout(self.log))
        self.enterContext(patch.dict("os.environ", {}, clear=True))
        self.fp = cd.fingerprint(self.env, "2")

    def output(self):
        return dict(line.split("=", 1) for line in self.outputs.read_text().splitlines())

    def assert_no_mutation(self, client):
        self.assertEqual(client.deleted, [])
        self.assertTrue(all(method == "GET" for method, _ in client.calls))



class RetryTests(Base):
    def test_first_failure_records_then_discards_once(self):
        client, records = CDClient(), FakeRecords([ours()])
        state = Path(self.temp.name) / "state"
        candidate = cd.check(client, self.env, state, records)
        self.assertEqual(candidate, {"id": "2", "fp": self.fp, "recorded": False})
        self.assert_no_mutation(client)
        self.assertEqual(self.output()["upload"], "true")
        self.assertEqual(self.output()["record_name"], f"windows-store-cd-retry-{TAG}")
        record = json.loads((state / "retry" / cd.RECORD_FILE).read_text())
        self.assertEqual(record, {"kind": "retry", "tag": TAG, "submission": self.fp})
        # The record upload step makes it visible; only then is the draft deleted.
        records.retry_record = {"fp": self.fp, "at": NOW}
        cd.discard(client, self.env, records, sleep=lambda _: None)
        self.assertEqual(client.deleted, ["/submissions/2"])
        self.assertIn("2026-12-22 06:04 UTC", self.log.getvalue())

    def test_discard_refuses_until_the_retry_record_is_visible(self):
        client, records = CDClient(), FakeRecords([ours()])
        with self.assertRaisesRegex(store.StoreError, "not visible"):
            cd.discard(client, self.env, records, sleep=lambda _: None)
        self.assert_no_mutation(client)

    def test_any_differing_condition_keeps_the_draft(self):
        commit_failed = lambda errors: {"status": "CommitFailed", "statusDetails": {"errors": errors}}
        cases = {
            "human or other workflow draft": dict(records=FakeRecords()),
            "recorded for another version": dict(records=FakeRecords([cd.created_name("v1.2.2", self.fp)])),
            "under certification": dict(client=CDClient({"status": "Certification"})),
            "uncommitted draft": dict(client=CDClient({"status": "PendingCommit"})),
            "commit in progress": dict(client=CDClient({"status": "CommitStarted"})),
            "other failed state": dict(client=CDClient({"status": "CertificationFailed", "statusDetails": {
                "errors": [{"code": "InvalidState"}]}})),
            "InvalidState plus another code": dict(client=CDClient(commit_failed(
                [{"code": "InvalidState"}, {"code": "ServiceError"}]))),
            "another code": dict(client=CDClient(commit_failed([{"code": "PackageValidationFailed"}]))),
            "unknown code": dict(client=CDClient(commit_failed([{"code": "Invented"}]))),
            "no error code": dict(client=CDClient(commit_failed([]))),
            "unreadable errors": dict(client=CDClient({"status": "CommitFailed", "statusDetails": {"errors": "x"}})),
            "missing details": dict(client=CDClient({"status": "CommitFailed"})),
            "unknown state": dict(client=CDClient({"status": "Invented"})),
            "older version draft": dict(client=CDClient(packages=[
                {"fileName": "Sigma-Studio-Store-1.2.2-x64.appx", "fileStatus": "Uploaded", "version": "1.2.2.0"}])),
            "mismatched package version": dict(client=CDClient(packages=[
                {"fileName": "Sigma-Studio-Store-1.2.3-x64.appx", "fileStatus": "Uploaded", "version": "1.2.4.0"}])),
            "two packages": dict(client=CDClient(packages=[
                {"fileName": "old.appx", "fileStatus": "Uploaded"},
                {"fileName": "Sigma-Studio-Store-1.2.3-x64.appx", "fileStatus": "Uploaded"}])),
            "unreadable packages": dict(client=CDClient(packages="x")),
            "retry already used": dict(records=FakeRecords([ours()], {"fp": "f" * 24, "at": NOW})),
            "unreadable retry record": dict(records=FakeRecords([ours()], {"fp": None, "at": NOW})),
        }
        wrong_app = CDClient()
        wrong_app.app["publisherName"] = "CN=Other"
        cases["other application"] = dict(client=wrong_app)
        for name, case in cases.items():
            with self.subTest(name):
                client = case.get("client") or CDClient()
                records = case.get("records") or FakeRecords([ours()])
                for step in ("plan", "check", "discard"):
                    with self.assertRaises(store.StoreError):
                        if step == "plan":
                            # An accepted or in-progress submission is deferred, never recovered.
                            if release.plan(client, self.env, TAG, records) != "recover":
                                raise store.StoreError("not recovered")
                        elif step == "check":
                            cd.check(client, self.env, Path(self.temp.name) / name, records)
                        else:
                            records.retry_record = records.retry_record or {"fp": self.fp, "at": NOW}
                            cd.discard(client, self.env, records, sleep=lambda _: None)
                            records.retry_record = case.get("records", FakeRecords()).retry_record
                    self.assert_no_mutation(client)

    def test_published_baseline_alone_is_never_deleted(self):
        client = CDClient()
        client.app.pop("pendingApplicationSubmission")
        records = FakeRecords([ours()], {"fp": self.fp, "at": NOW})
        self.assertIsNone(cd.check(client, self.env, Path(self.temp.name) / "s", records))
        self.assertEqual(self.output()["discard"], "false")
        self.assertIsNone(cd.discard(client, self.env, records, sleep=lambda _: None))
        self.assert_no_mutation(client)

    def test_second_failure_stops_red_and_keeps_its_draft(self):
        # The first draft (submission 2) used the retry; the second (submission 3) failed again.
        client = CDClient(pending="3")
        records = FakeRecords([ours(), ours(submission="3")], {"fp": self.fp, "at": NOW})
        for step in (lambda: release.plan(client, self.env, TAG, records),
                     lambda: cd.check(client, self.env, Path(self.temp.name) / "s", records),
                     lambda: cd.discard(client, self.env, records, sleep=lambda _: None)):
            with self.assertRaisesRegex(store.StoreError, "already used its one automatic retry"):
                step()
        self.assert_no_mutation(client)

    def test_resume_after_record_upload_deletes_the_same_draft_once(self):
        # The run died after uploading the retry record but before DELETE.
        client = CDClient()
        records = FakeRecords([ours()], {"fp": self.fp, "at": NOW})
        self.assertEqual(release.plan(client, self.env, TAG, records), "recover")
        candidate = cd.check(client, self.env, Path(self.temp.name) / "s", records)
        self.assertTrue(candidate["recorded"])
        self.assertEqual(self.output()["upload"], "false")
        cd.discard(client, self.env, records, sleep=lambda _: None)
        # A second recovery (rerun or the next hourly CD) finds nothing to delete.
        cd.discard(client, self.env, records, sleep=lambda _: None)
        self.assertEqual(client.deleted, ["/submissions/2"])

    def test_next_attempt_waits_two_hours_after_the_discard(self):
        client = FakeClient()
        records = FakeRecords([ours()], {"fp": self.fp, "at": NOW})
        for now, expected in [(NOW + timedelta(minutes=37), "deferred"),
                              (NOW + timedelta(hours=1, minutes=59), "deferred"),
                              (NOW + timedelta(hours=2, minutes=37), "ready")]:
            with self.subTest(now=now):
                self.assertEqual(release.plan(client, self.env, TAG, records, now=now), expected)
        self.assertIn("2026-12-22 06:04 UTC", self.log.getvalue())
        self.assertTrue(all(method == "GET" for method, _ in client.calls))
        # Once the version is published, the old retry record no longer matters.
        client.previous["applicationPackages"][0]["version"] = "1.2.3.0"
        self.assertEqual(release.plan(client, self.env, TAG, records, now=NOW), "current")

    def test_failure_summary_is_categories_only(self):
        details = {
            "This submission has validation errors that can't be shown via the API.": ["api-hidden-validation"],
            "Accept the updated App Developer Agreement in Partner Center.": ["agreement"],
            "Another submission is already in progress for this product.": ["overlap"],
            "One or more packages failed validation.": ["package-validation"],
            "An internal service error occurred. Try again later.": ["transient-service"],
            "Something new and private.": ["unclassified"],
        }
        for text, kinds in details.items():
            with self.subTest(text):
                summary = cd.classify({"statusDetails": {"errors": [{"code": "InvalidState", "details": text}]}})
                self.assertEqual(summary["kinds"], kinds)
        summary = cd.classify({"statusDetails": {"errors": [{"code": "InvalidState", "details": PRIVATE_DETAIL}],
                                                 "certificationReports": [{"reportUrl": PRIVATE_URL}]}})
        self.assertTrue(summary["correlation"])
        self.assertEqual(summary["reports"], 1)
        client = CDClient()
        client.status["statusDetails"]["certificationReports"] = [{"reportUrl": PRIVATE_URL}]
        cd.check(client, self.env, Path(self.temp.name) / "s", FakeRecords([ours()]))
        log = self.log.getvalue()
        self.assertIn("codes=InvalidState,Other", log)
        self.assertIn("correlation ID present", log)
        for private in [PRIVATE_DETAIL, "0f8fad5b", "private-warning", PRIVATE_URL, ENV["WINDOWS_STORE_CLIENT_SECRET"]]:
            self.assertNotIn(private, log)
        self.assertNotIn(ENV["WINDOWS_STORE_CLIENT_SECRET"], self.outputs.read_text())


class SubmitTests(Base):
    def setUp(self):
        super().setUp()
        self.path = Path(self.temp.name) / "Sigma-Studio-Store-1.2.3-x64.appx"
        with zipfile.ZipFile(self.path, "w") as archive:
            archive.writestr("AppxManifest.xml", (
                '<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10">'
                '<Identity Name="Test.SigmaStudio" Publisher="CN=Test" Version="1.2.3.0" '
                'ProcessorArchitecture="x64"/></Package>'))
        self.env["STORE_PACKAGE_SHA256"] = hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.state = Path(self.temp.name) / "submit-state"

    def created(self, states):
        client = CDClient(states=states)
        client.status = None
        client.packages = client.previous["applicationPackages"]
        client.app.pop("pendingApplicationSubmission")
        cd.create(client, self.env, self.path, self.state)
        client.app["pendingApplicationSubmission"] = {"id": "2"}
        return client

    def test_create_records_the_draft_before_any_commit(self):
        client = self.created([])
        self.assertEqual([c for c in client.calls if c[0] != "GET"], [("POST", "/submissions")])
        self.assertEqual(self.output()["record_name"], ours(self.env))
        record = json.loads((self.state / "record" / cd.RECORD_FILE).read_text())
        self.assertEqual(record, {"kind": "created", "tag": TAG, "submission": self.fp})
        self.assertEqual((self.state / "submission").read_text(), "2")

    def test_commit_failed_is_handed_to_recovery_and_accepted_is_not(self):
        for states, expected in [(["CommitStarted", "CommitFailed"], "true"), (["PreProcessing"], "false")]:
            with self.subTest(states=states):
                self.outputs.unlink(missing_ok=True)
                self.state = Path(tempfile.mkdtemp(dir=self.temp.name)) / "s"
                client = self.created(states)
                result = cd.complete(client, self.env, self.path, self.state, FakeRecords([ours(self.env)]),
                                     sleep=lambda _: None, transport=lambda *a, **kw: None)
                self.assertEqual(result, states[-1])
                self.assertEqual(self.output()["commit_failed"], expected)
                self.assertEqual(client.calls.count(("POST", "/submissions/2/commit")), 1)
                self.assertEqual(client.calls.count(("POST", "/submissions")), 1)
                self.assertNotIn(PRIVATE_URL, self.log.getvalue())

    def test_unrecorded_or_replaced_draft_is_never_committed(self):
        client = self.created([])
        with self.assertRaisesRegex(store.StoreError, "not visible"):
            cd.complete(client, self.env, self.path, self.state, FakeRecords(), sleep=lambda _: None)
        client.app["pendingApplicationSubmission"] = {"id": "9"}
        with self.assertRaisesRegex(store.StoreError, "not the recorded draft"):
            cd.complete(client, self.env, self.path, self.state, FakeRecords([ours(self.env)]),
                        sleep=lambda _: None)
        self.assertNotIn(("POST", "/submissions/2/commit"), client.calls)

    def test_interrupted_submission_is_not_created_twice(self):
        # The job died after the draft was created; a rerun and the next hourly CD both stop.
        client = self.created([])
        client.calls.clear()
        with self.assertRaisesRegex(store.StoreError, "existing submission"):
            cd.create(client, self.env, self.path, Path(self.temp.name) / "rerun")
        client.states = iter(["PendingCommit"])
        with self.assertRaises(store.StoreError):
            release.plan(client, self.env, TAG, FakeRecords([ours(self.env)]))
        self.assertTrue(all(method == "GET" for method, _ in client.calls))


class RecordTests(unittest.TestCase):
    def setUp(self):
        self.env = {**ENV, "GITHUB_REPOSITORY": "owner/repo"}
        self.run = {"path": cd.CD_WORKFLOW, "head_branch": "main", "event": "schedule",
                    "repository": {"full_name": "owner/repo"}, "head_repository": {"full_name": "owner/repo"}}

    def records(self, artifacts, run=None, record=None):
        def gh(args):
            if "/actions/runs/" in args[1]:
                return run or self.run
            return {"artifacts": artifacts}

        def gh_bytes(args):
            data = io.BytesIO()
            with zipfile.ZipFile(data, "w") as archive:
                archive.writestr(cd.RECORD_FILE, json.dumps(record or {}))
            return data.getvalue()

        return cd.Records(self.env, gh=gh, gh_bytes=gh_bytes)

    def artifact(self, name, **changes):
        return {"id": 5, "name": name, "expired": False, "created_at": "2026-12-22T04:04:00Z",
                "workflow_run": {"id": 7}, **changes}

    def test_only_records_from_this_workflow_on_main_count(self):
        name = cd.created_name(TAG, "a" * 24)
        self.assertTrue(self.records([self.artifact(name)]).created(TAG, "a" * 24))
        for change in [{"path": ".github/workflows/checks.yml"}, {"head_branch": "feature"},
                       {"event": "pull_request"}, {"head_repository": {"full_name": "fork/repo"}},
                       {"repository": {"full_name": "other/repo"}}]:
            with self.subTest(change=change):
                self.assertFalse(self.records([self.artifact(name)], run={**self.run, **change}).created(TAG, "a" * 24))
        self.assertFalse(self.records([self.artifact(name + "0")]).created(TAG, "a" * 24))
        self.assertFalse(self.records([self.artifact(name, workflow_run={})]).created(TAG, "a" * 24))

    def test_retry_record_is_read_and_anything_odd_counts_as_used(self):
        name = cd.retry_name(TAG)
        good = {"kind": "retry", "tag": TAG, "submission": "a" * 24}
        at = datetime(2026, 12, 22, 4, 4, tzinfo=timezone.utc)
        self.assertIsNone(self.records([]).retry(TAG))
        self.assertEqual(self.records([self.artifact(name)], record=good).retry(TAG), {"fp": "a" * 24, "at": at})
        for artifacts, record in [([self.artifact(name, expired=True)], good),
                                  ([self.artifact(name), self.artifact(name, id=6)], good),
                                  ([self.artifact(name)], {**good, "tag": "v1.2.2"}),
                                  ([self.artifact(name)], {**good, "submission": "2"})]:
            with self.subTest(artifacts=artifacts, record=record):
                self.assertEqual(self.records(artifacts, record=record).retry(TAG), {"fp": None, "at": at})

    def test_fingerprint_hides_the_submission_id_and_follows_the_secret(self):
        fp = cd.fingerprint(self.env, "1152921505000000002")
        self.assertRegex(fp, r"^[0-9a-f]{24}$")
        self.assertEqual(fp, cd.fingerprint(self.env, "1152921505000000002"))
        self.assertNotEqual(fp, cd.fingerprint({**self.env, "WINDOWS_STORE_CLIENT_SECRET": "rotated"},
                                               "1152921505000000002"))

    def test_cd_commands_run_only_on_main_dispatch_or_schedule(self):
        for change in [{"GITHUB_REF": "refs/heads/feature"}, {"GITHUB_EVENT_NAME": "pull_request"}]:
            env = {**self.env, "GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "schedule", **change}
            with patch.dict("os.environ", env, clear=True), patch.object(store, "StoreClient") as client, \
                    patch("sys.argv", ["windows_store_cd.py", "discard"]):
                with self.assertRaises(store.StoreError):
                    cd.main()
                client.assert_not_called()


if __name__ == "__main__":
    unittest.main()
