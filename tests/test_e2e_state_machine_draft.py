import importlib.util
from pathlib import Path
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "e2e-state-machine-draft.py"
spec = importlib.util.spec_from_file_location("draft_e2e", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(module)


class LoopbackBoundaryTests(unittest.TestCase):
    def test_accepts_only_exact_local_dev_origins_and_root(self):
        self.assertEqual(module.validate_base("http://127.0.0.1:5173/"), "http://127.0.0.1:5173/")
        self.assertEqual(module.validate_base("http://localhost:5173"), "http://localhost:5173")

    def test_rejects_lookalike_remote_credentials_ports_and_paths_before_launch(self):
        rejected = [
            "http://127.0.0.1.attacker.example:5173/",
            "https://127.0.0.1:5173/",
            "http://127.0.0.1:4173/",
            "http://user:pass@127.0.0.1:5173/",
            "http://localhost.evil.example:5173/",
            "http://127.0.0.1.:5173/",
            "http://localhost.:5173/",
            "http://example.com/",
            "http://127.0.0.1:5173/redirect",
            "http://127.0.0.1:5173/?next=https://example.com",
        ]
        for url in rejected:
            with self.subTest(url=url), self.assertRaises(ValueError):
                module.validate_base(url)

    def test_request_guard_compares_parsed_scheme_host_port_tuple(self):
        base = module.parsed_origin("http://127.0.0.1:5173/")
        self.assertTrue(module.check_request_url("http://127.0.0.1:5173/src/main.tsx", base))
        for url in (
            "http://127.0.0.1.attacker.example:5173/x",
            "http://127.0.0.1:4173/x",
            "https://127.0.0.1:5173/x",
            "http://localhost:5173/x",
            "https://example.com/x",
            "not a url",
        ):
            with self.subTest(url=url):
                self.assertFalse(module.check_request_url(url, base))


if __name__ == "__main__":
    unittest.main()
