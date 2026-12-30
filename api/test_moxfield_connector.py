import unittest
import logging
import re
from unittest.mock import Mock, patch

from services.http_logging import logged_get
from services.moxfield_connector import MoxfieldConnector


class MoxfieldConnectorTests(unittest.TestCase):
    @patch("services.moxfield_connector.sleep")
    @patch("services.moxfield_connector.MoxfieldConnector._new_scraper")
    @patch("services.moxfield_connector.logged_get")
    def test_binder_page_failure_reports_status_and_page(self, logged_get, scraper, sleep):
        first_page = Mock(status_code=200)
        first_page.json.return_value = {"data": [{"card": "first"}], "totalPages": 2}
        denied = Mock(status_code=403)
        logged_get.side_effect = [first_page] + [denied] * 5

        with self.assertLogs("services.moxfield_connector", level="INFO") as logs:
            with self.assertRaisesRegex(RuntimeError, r"HTTP 403.*binder content page 2.*after 5 attempts"):
                MoxfieldConnector.get_binder_content("example")
        self.assertIn("Loaded binder example page 1/2: 1 entries (1 total)", "\n".join(logs.output))
        self.assertIn("Retrying binder content page 2", "\n".join(logs.output))
        self.assertEqual(logged_get.call_count, 6)
        self.assertEqual(sleep.call_count, 4)
        self.assertEqual(logged_get.call_args.kwargs["params"]["pageNumber"], 2)
        self.assertTrue(all(call.kwargs["timeout"] == 15 for call in logged_get.call_args_list))

    @patch("services.moxfield_connector.MoxfieldConnector._new_scraper")
    @patch("services.moxfield_connector.logged_get")
    def test_explicit_timeout_is_preserved(self, logged_get, scraper):
        logged_get.return_value = Mock(status_code=200)
        MoxfieldConnector._get("https://example.test", "deck", "id", timeout=7)
        self.assertEqual(logged_get.call_args.kwargs["timeout"], 7)


class HttpLoggingTests(unittest.TestCase):
    def test_failure_logs_correlated_attempt_and_only_diagnostic_headers(self):
        response = Mock(
            status_code=403,
            content=b"private response body",
            headers={"CF-Ray": "ray-id", "Retry-After": "30", "Set-Cookie": "secret-cookie"},
        )
        client = Mock()
        client.get.return_value = response
        logger = logging.getLogger("test.http_logging")

        with self.assertLogs(logger, level="INFO") as logs:
            result = logged_get(
                client, "https://example.test", logger=logger, service="Test",
                attempt=2, max_attempts=5, params={"pageNumber": 3},
            )

        self.assertIs(result, response)
        output = "\n".join(logs.output)
        ids = re.findall(r"request_id=([0-9a-f]{12})", output)
        self.assertEqual(len(ids), 3)
        self.assertEqual(len(set(ids)), 1)
        self.assertIn("pageNumber", output)
        self.assertIn("attempt 2/5", output)
        self.assertIn("status=403", output)
        self.assertIn("ray-id", output)
        self.assertIn("Retry-After", output)
        self.assertNotIn("secret-cookie", output)
        self.assertNotIn("private response body", output)

    def test_exception_log_identifies_outbound_attempt(self):
        client = Mock()
        client.get.side_effect = TimeoutError("timed out")
        with self.assertLogs("test.http_logging", level="INFO") as logs:
            with self.assertRaises(TimeoutError):
                logged_get(
                    client, "https://example.test", logger=logging.getLogger("test.http_logging"),
                    service="Test", attempt=1, max_attempts=5,
                )
        ids = re.findall(r"request_id=([0-9a-f]{12})", "\n".join(logs.output))
        self.assertEqual(len(ids), 2)
        self.assertEqual(ids[0], ids[1])
        self.assertIn("TimeoutError: timed out", "\n".join(logs.output))


if __name__ == "__main__":
    unittest.main()
