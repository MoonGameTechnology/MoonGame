"""Non-privileged policy tests. No system configuration changes."""
import contextlib
import io
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).parent
control = runpy.run_path(str(ROOT / 'averion-control'))
options = control['main'].__globals__


class Policy(unittest.TestCase):
    def test_exact_actions(self):
        for role, extra in [('averion-ops', 'disk'), ('averion-sec', 'alerts'),
                            ('averion-release', 'version')]:
            for command in ('health', 'disk', 'version', 'alerts', 'health ', 'health extra',
                            '', 'Health', 'health\n', 'maintenance', 'shell'):
                self.assertEqual(control['allowed']({role}, command), command in ('health', extra))
        self.assertFalse(control['allowed']({'unassigned'}, 'health'))

    def test_bounded_projection(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(options, METRICS=root):
            p = Path(root) / 'host.prom'
            value = 'moongame_build_info{version="1234abcd"} 1\n'
            p.write_text(value + 'private 33\n')
            self.assertEqual(control['report']('version'), 'version=1234abcd')
            for invalid in [value * 2, '', 'x' * 1048577, value.replace('abcd', 'extra')]:
                p.write_text(invalid)
                with self.assertRaises(ValueError):
                    control['report']('version')
            p.write_text(value)
            os.utime(p, (1, 1))
            with self.assertRaises(ValueError):
                control['report']('version')
            p.rename(Path(root) / 'other')
            p.symlink_to('other')
            with self.assertRaises(OSError):
                control['report']('version')

    def test_only_exact_confined_invocation_and_no_echo(self):
        events = []
        def audit(action, result):
            events.append((action, result))
        with patch.dict(options, audit=audit), patch('os.getuid', return_value=12345), \
                patch('os.geteuid', return_value=12345), patch('os.getgroups', return_value=[]), \
                patch('grp.getgrgid', return_value=type('Group', (), {'gr_name': 'averion-ops'})):
            for profile, args, command, expected in [
                ('unconfined', [], 'disk', 1),
                (options['PROFILE'], ['-c', 'extra'], 'disk', 1),
                (options['PROFILE'], [], 'disk private', 1),
                (options['PROFILE'], [], 'alerts', 1),
                (options['PROFILE'], ['-c', options['PROGRAM']], 'disk', 0),
            ]:
                out = io.StringIO()
                with patch('builtins.open', return_value=io.StringIO(profile)), \
                        patch.dict(os.environ, SSH_ORIGINAL_COMMAND=command), \
                        patch('sys.argv', ['control'] + args), \
                        contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
                    self.assertEqual(control['main'](), expected)
                    self.assertNotIn('private', out.getvalue())
                    self.assertEqual(events[-1], ('unknown', 'denied') if expected else ('disk', 'ok'))


if __name__ == '__main__':
    unittest.main()
