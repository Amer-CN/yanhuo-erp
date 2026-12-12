import importlib.util
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("e2e-opening-stock.py")
SPEC = importlib.util.spec_from_file_location("e2e_opening_stock", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class LoopbackGuardTests(unittest.TestCase):
    def test_allows_loopback_bases(self):
        for url in (
            "http://127.0.0.1:5173/",
            "https://localhost/app/",
            "http://[::1]:4173/",
        ):
            with self.subTest(url=url):
                self.assertTrue(MODULE.is_loopback_base(url))

    def test_rejects_public_or_credentialed_bases(self):
        for url in (
            "https://example.com/",
            "http://192.168.1.20:5173/",
            "http://user:password@localhost:5173/",
            "file:///tmp/app/index.html",
        ):
            with self.subTest(url=url):
                self.assertFalse(MODULE.is_loopback_base(url))

    def test_only_local_requests_and_embedded_resources_are_allowed(self):
        self.assertTrue(MODULE.is_allowed_request_url("http://127.0.0.1:4182/src/main.tsx"))
        self.assertTrue(MODULE.is_allowed_request_url("data:image/svg+xml;base64,abc"))
        self.assertTrue(MODULE.is_allowed_request_url("blob:http://localhost/app"))
        self.assertFalse(MODULE.is_allowed_request_url("https://api.example.com/rest/v1/records"))


if __name__ == "__main__":
    unittest.main()
