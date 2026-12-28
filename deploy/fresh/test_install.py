"""Black-box the installer boundaries without a network or host services."""
from contextlib import ExitStack, redirect_stdout
from io import StringIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import subprocess
import install


class Installer(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.stdout = stack.enter_context(redirect_stdout(StringIO()))
        self.tmp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.multiple(install, STATE=self.tmp/'state', WORK=self.tmp/'job',
                                           OPS=self.tmp/'ops', APK=self.tmp/'apk'/'token'))
        self.mail = stack.enter_context(patch.object(install, 'check_smtp'))
        self.key = stack.enter_context(patch.object(install, 'password', return_value='fixture-secret'))
        self.inp = stack.enter_context(patch('builtins.input'))
        self.commands = []
        self.failure = None

        def run(*cmd, **kwargs):
            self.assertNotIn('fixture-secret', str(cmd))
            name = Path(cmd[1]).name if cmd[0] == 'bash' else cmd[0]
            if name == 'edge.sh':
                name = cmd[2]
            if name != 'systemctl' or self.commands[-1:] != ['systemctl']:
                self.commands.append(name)
            if self.failure == name:
                raise subprocess.CalledProcessError(1, [name])
        stack.enter_context(patch.object(install, 'call', side_effect=run))
        self.revision = 'a' * 40

    def setup_answers(self, registry='', apk='', confirm=None):
        host = 'playaverion.com' if apk else 'game.example.com'
        self.inp.side_effect = [host, '', '', 'post@example.com', '', registry,
                                *([apk] if apk else []), confirm or host]

    def test_independent_site_skips_release_token_and_warns(self):
        self.setup_answers()
        install.store_settings(self.revision)
        self.assertIn('playaverion.com', self.stdout.getvalue())
        self.assertIn('QR', self.stdout.getvalue())
        self.assertFalse(install.APK.parent.exists())
        self.key.assert_called_once()

    def test_draft_failure_never_publishes_an_incomplete_job(self):
        write = install.private_write
        for fail in ['revision', 'server.env', 'registry.env', 'apk-token']:
            def interrupted(path, data):
                if path.name == fail:
                    raise OSError('fixture')
                write(path, data)
            self.setup_answers('reader', 'да')
            with patch.object(install, 'private_write', side_effect=interrupted), self.assertRaises(OSError):
                install.store_settings(self.revision)
            self.assertEqual(list(self.tmp.iterdir()), [])
        self.setup_answers('reader', 'да')
        install.store_settings(self.revision)
        self.assertTrue((install.STATE/'server.env').is_file())

    def stage_interrupted_job(self):
        self.setup_answers('reader', 'да')
        with patch.object(install, 'finish_settings', side_effect=OSError), self.assertRaises(OSError):
            install.store_settings(self.revision)
        return (install.WORK/'settings'/'server.env').read_bytes()

    def test_resume_before_and_after_token_publication_preserves_keys(self):
        original = self.stage_interrupted_job()
        with patch.object(install, 'require_space'), patch.object(install, 'retry_access'):
            with self.assertRaises(SystemExit):
                install.resume_settings('b' * 40)
            self.inp.side_effect = ['да', 'да']
            with patch.object(install, 'private_write', side_effect=OSError), self.assertRaises(OSError):
                install.resume_settings(self.revision)
            self.assertFalse(install.APK.parent.exists())
            install.publish_apk_token(install.WORK/'apk-token')
            token_inode = install.APK.stat().st_ino
            install.resume_settings(self.revision)
            self.assertEqual(token_inode, install.APK.stat().st_ino)
            self.assertEqual(original, (install.STATE/'server.env').read_bytes())
            self.assertTrue((install.STATE/'registry.env').is_file())
            self.assertFalse((install.WORK/'apk-token').exists())
            self.assertFalse((install.WORK/'settings').exists())
            self.assertEqual(self.commands, [])
            (install.WORK/'complete').touch()
            with self.assertRaises(SystemExit):
                install.resume_settings(self.revision)

    def test_no_adoption_of_foreign_state_or_mismatched_token(self):
        self.stage_interrupted_job()
        install.APK.parent.mkdir(mode=0o700)
        install.APK.write_text('other')
        install.APK.chmod(0o600)
        with self.assertRaises(SystemExit):
            install.finish_settings()
        self.assertEqual(install.APK.read_text(), 'other')
        self.assertFalse(install.STATE.exists())
        install.STATE.mkdir()
        (install.STATE/'server.env').write_text('existing')
        with self.assertRaises(SystemExit):
            install.finish_settings()
        self.assertEqual((install.STATE/'server.env').read_text(), 'existing')
        self.assertEqual(self.commands, [])

    def test_domain_and_input(self):
        self.assertEqual(install.domain('GAME.EXAMPLE.org'), 'game.example.org')
        for bad in ['localhost','game:no','https://foo.org','x..org','a-b-.org','127.0.0.1','a\nb.com']:
            with self.assertRaises(SystemExit):
                install.domain(bad)
        for bad in ['','foo\nPROD=0','${PASSWORD}','name#value','"value"','a b']:
            with self.assertRaises(SystemExit):
                install.field(bad, 'smtp')

    def test_confirmation_and_mail_precede_changes(self):
        self.setup_answers(confirm='no')
        with self.assertRaises(SystemExit):
            install.store_settings(self.revision)
        self.mail.assert_not_called()
        self.setup_answers()
        self.mail.side_effect = SystemExit('mail')
        with self.assertRaises(SystemExit):
            install.store_settings(self.revision)
        self.assertFalse(install.STATE.exists())
        self.assertFalse(install.WORK.exists())

    def test_secure_defaults_and_order(self):
        self.setup_answers('reader','да')
        install.store_settings(self.revision)
        for file in [install.STATE/'server.env', install.STATE/'registry.env', install.APK]:
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        config = dict(x.split('=', 1) for x in (install.STATE/'server.env').read_text().splitlines())
        self.assertEqual([config[k] for k in ('PROD','DB_AUTO_MIGRATE','DB_REQUIRE_LEAST_PRIVILEGE',
                         'PUBLIC_RELEASE','AUTODEPLOY','FFA_ROTATION')], ['1','0','1','0','0','0'])
        self.assertEqual(config['DB_RUNTIME_USER'], 'vd_app_v1')
        self.assertEqual(config['MATCHES'], '0')
        self.assertEqual(config['BOT_FILL_PERCENT'], '0')
        keys = [v for v in config.values() if len(v) == 64]
        self.assertEqual(len(set(keys)), 6)
        install.deploy(self.revision)
        self.assertEqual(self.commands, ['host.sh','docker','install-autodeploy.sh','verify',
                                         'operations.sh','moongame','systemctl','open'])
        self.assertIn('AUTODEPLOY=1\n',(install.STATE/'server.env').read_text())
        self.assertNotIn('fixture-secret', self.stdout.getvalue())
        self.assertTrue((install.WORK/'complete').exists())

    def test_failure_does_not_open_or_resume_updates(self):
        self.setup_answers()
        install.store_settings(self.revision)
        original = (install.STATE/'server.env').read_bytes()
        for phase in ('host.sh','install-autodeploy.sh','verify','operations.sh','moongame','systemctl','open'):
            self.failure = phase
            self.commands.clear()
            with self.assertRaises(subprocess.CalledProcessError):
                install.deploy(self.revision)
            self.assertEqual(self.commands[-1], phase)
            self.assertFalse((install.WORK/'complete').exists())
            self.assertEqual(original, (install.STATE/'server.env').read_bytes())
        self.failure = None
        self.commands.clear()
        install.deploy(self.revision)
        self.assertEqual(self.commands,['verify','moongame','systemctl','open'])

    def test_resume_allows_installed_files_but_keeps_disk_reserve(self):
        with patch.object(install.shutil, 'disk_usage') as usage:
            usage.return_value.free = 20 * 1024**3
            install.require_space(resume=False)
            usage.return_value.free = 16 * 1024**3
            with self.assertRaisesRegex(SystemExit, '20 ГиБ'):
                install.require_space(resume=False)
            install.require_space(resume=True)
            usage.return_value.free = 8 * 1024**3 - 1
            with self.assertRaisesRegex(SystemExit, '8 ГиБ'):
                install.require_space(resume=True)

    def test_existing_game_refused_before_any_host_operation(self):
        install.STATE.mkdir()
        (install.STATE/'server.env').write_text('fixture')
        with self.assertRaisesRegex(SystemExit, 'чистая'):
            install.fresh()
        self.assertEqual((install.STATE/'server.env').read_text(),'fixture')
        self.assertEqual(self.commands, [])

    def test_retry_replaces_only_the_requested_registry_credential(self):
        self.setup_answers()
        install.store_settings(self.revision)
        before = (install.STATE/'server.env').read_bytes()
        (install.WORK/'registry').touch()
        self.inp.side_effect = ['registry-reader']
        install.retry_access()
        self.assertFalse((install.WORK/'registry').exists())
        self.assertIn('VOID_REGISTRY_USER=registry-reader', (install.STATE/'registry.env').read_text())
        self.assertEqual(before, (install.STATE/'server.env').read_bytes())

    def test_smtp_tls_before_authentication(self):
        # Unpatch only the function under test. Network entry points stay mocked.
        check = original_check_smtp
        with patch.object(install.smtplib, 'SMTP') as smtp, patch.object(install.smtplib,'SMTP_SSL') as implicit:
            opts = dict(SMTP_HOST='mail.example.com', SMTP_PORT='587', SMTP_TLS_MODE='starttls',
                        SMTP_USER='fixture',SMTP_PASSWORD='fixture-secret')
            check(opts)
            conn = smtp.return_value.__enter__.return_value
            self.assertEqual([c[0] for c in conn.method_calls], ['starttls','login'])
            check(dict(opts, SMTP_TLS_MODE='implicit', SMTP_PORT='465'))
            implicit.return_value.__enter__.return_value.login.assert_called_once()
            smtp.side_effect = OSError('fixture-secret')
            with self.assertRaises(SystemExit) as failure:
                check(opts)
            self.assertNotIn('fixture-secret',str(failure.exception))


original_check_smtp = install.check_smtp
if __name__ == '__main__':
    unittest.main()
