#!/usr/bin/python3 -I
"""Interactive first installation. No branch for adopting an existing game."""
import fcntl
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import smtplib
import ssl
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
OPS = Path('/opt/moongame-ops')
STATE = Path('/var/lib/moongame')
WORK = Path('/var/lib/averion-fresh')
APK = Path('/etc/moongame-apk-publish/github-token')
PLAN = """Averion · новая игра на чистой Ubuntu 26.04 x86_64
1. Проверить машину и ревизию, запросить домен, SMTP и доступ к образам.
2. Установить Docker, AppArmor, зависимости и служебные учётные записи.
3. Проверить подписи игры и Caddy, подготовить TLS и пустые базы с отдельными ролями.
4. Запустить авторизацию и игру за закрытым входом, проверить HTTPS и WAF.
5. Включить сверку экономики, мониторинг и выбранные службы, проверить готовность.
6. Открыть вход для плейтеста и разрешить автоматические обновления.
Нужны DNS этого VPS, порты 80/443 и подтверждённый отправитель SMTP.
Внешний бэкап, публикация в магазинах и перенос игроков в этот сценарий не входят."""


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def call(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def private_write(path, data):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)
    sync_directory(path.parent)


def sync_directory(path):
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def domain(raw):
    name = raw.strip().lower()
    parts = name.split('.')
    require(1 < len(parts) and len(name) <= 253 and re.fullmatch(r'[a-z]{2,63}', parts[-1])
            and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', item)
                    for item in parts), 'Укажите домен без протокола и порта.')
    return name


def field(value, label):
    # Reuse the same single-line representation across Compose and host scripts.
    require(re.fullmatch(r'[a-zA-Z0-9._@+:/=,%!-]{1,512}', value),
            'Пустое или неподдерживаемое значение поля «' + label + '».')
    return value


def password(prompt):
    require(sys.stdin.isatty(), 'Ввод секретов требует терминала.')
    return field(getpass.getpass(prompt + ' '), prompt)


def check_smtp(values):
    tls = ssl.create_default_context()
    implicit = values['SMTP_TLS_MODE'] == 'implicit'
    client = smtplib.SMTP_SSL if implicit else smtplib.SMTP
    opts = {'context': tls} if implicit else {}
    try:
        with client(values['SMTP_HOST'], int(values['SMTP_PORT']), timeout=12, **opts) as conn:
            if not implicit:
                conn.starttls(context=tls)
            conn.login(values['SMTP_USER'], values['SMTP_PASSWORD'])
    except (OSError, smtplib.SMTPException, UnicodeError):
        raise SystemExit('SMTP не подтвердил соединение и вход. Проверьте адрес, TLS и доступ.') from None


def settings():
    name = domain(input('Домен игры > '))
    host = domain(input('Сервер SMTP [smtp.resend.com] > ') or 'smtp.resend.com')
    port = input('Порт SMTP [465] или 587 > ') or '465'
    require(port in ('465', '587'), 'Допустимы 465 и 587.')
    sender = field(input('Подтверждённый адрес отправителя > '), 'SMTP_FROM')
    require(sender.count('@') == 1 and not sender.startswith('@'), 'Нужен адрес отправителя.')
    domain(sender.split('@')[1])
    user = field(input('Пользователь SMTP [resend] > ') or 'resend', 'SMTP_USER')
    mail = dict(SMTP_HOST=host, SMTP_PORT=port, SMTP_USER=user, SMTP_FROM=sender,
                SMTP_TLS_MODE='implicit' if port == '465' else 'starttls',
                SMTP_PASSWORD=password('Пароль SMTP или ключ Resend >'))
    registry = input('Логин GitHub для закрытого реестра [Enter для открытого] > ').strip()
    if registry:
        registry = field(registry, 'GitHub')
        token = password('Токен только для чтения образов >')
    release_site = json.loads((REPO/'mobile/distribution.json').read_text())['origin']
    apk = False
    if 'https://' + name == release_site:
        apk = input('Публиковать готовые APK из GitHub? [да/Нет] > ').strip().lower() in ('да', 'y', 'yes')
    else:
        print('Готовые APK подключаются к', release_site + '. На этом домене скачивание и QR скрыты.')
        print('Для отдельного сервера нужна своя сборка Android и канал обновлений.')
    if apk:
        apk_token = password('Отдельный токен для чтения APK >')
    print('Новая пустая игра на', name, '· защищённый плейтест, независимый бэкап отложен.')
    require(input('Подтверди установку и проверку входа SMTP повторным вводом домена > ').strip() == name,
            'Отменено до установки.')
    check_smtp(mail)
    config = dict(DOMAIN=name, ALLOWED_ORIGINS='https://' + name, RESET_BASE_URL='https://' + name,
                  PROD='1', PUBLIC_RELEASE='0', BACKUP_POLICY='deferred-playtest',
                  DB_AUTO_MIGRATE='0', DB_REQUIRE_LEAST_PRIVILEGE='1', DB_RUNTIME_USER='vd_app_v1',
                  GATE='1', SEAT_LOCK='1', SECURITY_AUDIT='1', ACCOUNT_DELETION_ENABLED='0',
                  PORT='8788', SERVER_BIND='127.0.0.1', TIME_SCALE='1', MATCHES='0',
                  FFA_ROTATION='0', BOT_FILL_PERCENT='0', AUTODEPLOY='0', AUTODEPLOY_WINDOW='',
                  **mail)
    for key in ('AUTH_JWT_SECRET', 'POSTGRES_PASSWORD', 'DB_RUNTIME_PASSWORD',
                'METRICS_TOKEN', 'METRICS_READER_TOKEN', 'ANALYTICS_SALT'):
        config[key] = secrets.token_hex(32)
    return config, (registry, token) if registry else None, apk_token if apk else None


def fresh():
    forbidden = [STATE, OPS, APK.parent, Path('/opt/moongame'), Path('/etc/averion'),
                 Path('/etc/averion-witness'), Path('/usr/local/bin/moongame'),
                 Path('/etc/apparmor.d/moongame-container'), Path('/etc/docker'),
                 Path('/var/lib/docker'), Path('/var/lib/containerd'), Path('/var/lib/private/averion-witness')]
    for folder in ('/var/lib', '/etc', '/etc/systemd/system', '/usr/local/lib'):
        forbidden.extend(Path(folder).glob('moongame*'))
        forbidden.extend(Path(folder).glob('averion-*'))
    for path in forbidden:
        require(not os.path.lexists(path), 'Нужна чистая машина. Уже существует ' + str(path))
    require(not any(shutil.which(x) for x in ('docker', 'dockerd', 'containerd', 'caddy')),
            'Уже установлен Docker, containerd или Caddy. Требуется чистый VPS.')
    require(not any(line.startswith(('moon-apk:', 'moon-observer:', 'moongame:'))
                    for line in Path('/etc/passwd').read_text().splitlines()), 'Служебное имя уже занято.')


def require_space(*, resume):
    # Packages and images already installed count towards the initial budget.
    # Preserve the resource guard's 8 GiB warning margin even on retries.
    reserve = 8 if resume else 20
    require(shutil.disk_usage('/var/lib').free >= reserve * 1024**3,
            f'Нужно минимум {reserve} ГиБ свободного места.')


def require_host():
    require(os.geteuid() == 0 and sys.stdin.isatty(), 'Запускай из терминала от root.')
    os_info = Path('/etc/os-release').read_text().splitlines()
    require('ID=ubuntu' in os_info and 'VERSION_ID="26.04"' in os_info
            and os.uname().machine == 'x86_64' and Path('/run/systemd/system').is_dir(),
            'Нужна Ubuntu Server 26.04 x86_64 с systemd.')
    require(int(Path('/proc/meminfo').read_text().split()[1]) >= 7_500_000, 'Нужно 8 ГБ памяти.')
    require(REPO.stat().st_uid == 0 and not REPO.stat().st_mode & 0o022,
            'Используй свежий клон, принадлежащий root.')
    require(not output('git', 'status', '--porcelain', '--untracked-files=all', '--', 'deploy', 'data', 'mobile'),
            'В исходниках есть локальные изменения. Используй чистый клон.')
    revision = output('git', 'rev-parse', 'HEAD')
    require(re.fullmatch('[a-f0-9]{40}', revision), 'Не удалось определить ревизию.')
    return revision


def store_settings(revision):
    values, registry, token = settings()
    # Publish a complete, resumable job in one rename. A crash before it leaves
    # neither WORK nor any host configuration for a retry to adopt.
    with tempfile.TemporaryDirectory(dir=WORK.parent, prefix='.averion-start-') as draft:
        job = Path(draft)
        state = job/'settings'
        state.mkdir(mode=0o700)
        private_write(job/'revision', revision + '\n')
        private_write(state/'server.env', ''.join(k + '=' + v + '\n' for k, v in values.items()))
        if registry:
            private_write(state/'registry.env', 'VOID_REGISTRY_USER=%s\nVOID_REGISTRY_TOKEN=%s\n' % registry)
        if token:
            private_write(job/'apk-token', token + '\n')
        require(not os.path.lexists(WORK), 'Уже существует каталог установки.')
        job.rename(WORK)
        sync_directory(WORK.parent)
    finish_settings()


def publish_apk_token(token):
    # /etc may be another filesystem. Publish the entire directory there too.
    require(not token.is_symlink() and token.is_file(), 'Проверьте доступ для публикации APK.')
    if not os.path.lexists(APK.parent):
        with tempfile.TemporaryDirectory(dir=APK.parent.parent, prefix='.averion-apk-') as draft:
            private_write(Path(draft)/APK.name, token.read_text())
            Path(draft).rename(APK.parent)
            sync_directory(APK.parent.parent)
    require(not APK.parent.is_symlink() and APK.parent.stat().st_uid == os.geteuid()
            and APK.parent.stat().st_mode & 0o077 == 0 and list(APK.parent.iterdir()) == [APK]
            and not APK.is_symlink() and APK.is_file() and APK.stat().st_mode & 0o077 == 0
            and APK.read_bytes() == token.read_bytes(),
            'Проверьте каталог публикации APK. Существующий доступ сохранён.')


def finish_settings():
    # WORK and STATE are siblings in /var/lib. Only the complete directory
    # crosses into STATE, so a retry never regenerates half of a set of keys.
    staged = WORK/'settings'
    token = WORK/'apk-token'
    if os.path.lexists(staged):
        require(not staged.is_symlink() and staged.is_dir() and (staged/'server.env').is_file()
                and all(f.name in ('server.env', 'registry.env') and not f.is_symlink() and f.is_file()
                        for f in staged.iterdir())
                and not os.path.lexists(STATE) and not (WORK/'host').exists(),
                'Обнаружено неожиданное состояние до запуска. Проверьте с оператором.')
        if os.path.lexists(token):
            publish_apk_token(token)
        else:
            require(not os.path.lexists(APK.parent), 'Обнаружен неожиданный каталог публикации APK.')
        staged.rename(STATE)
        sync_directory(STATE.parent)
        sync_directory(WORK)
    require(not STATE.is_symlink() and (STATE/'server.env').is_file() and not (STATE/'server.env').is_symlink(),
            'Проверьте конфигурацию сервера. Повторная инициализация запрещена.')
    if os.path.lexists(token):
        require(os.path.lexists(APK.parent), 'Проверьте каталог публикации APK.')
        publish_apk_token(token)
        token.unlink()
        sync_directory(WORK)


def resume_settings(revision):
    require(not WORK.is_symlink() and WORK.is_dir() and WORK.stat().st_uid == os.geteuid()
            and WORK.stat().st_mode & 0o077 == 0 and not os.path.lexists(WORK/'complete')
            and not (WORK/'revision').is_symlink() and (WORK/'revision').is_file()
            and (WORK/'revision').read_text().strip() == revision,
            'Установка завершена или состояние не совпало. Проверьте ревизию и этапы с оператором.')
    require_space(resume=True)
    require(input('Продолжить прерванную установку с теми же ключами? [да/Нет] > ') == 'да',
            'Отменено.')
    finish_settings()
    retry_access()


def retry_access():
    # A rejected registry login should not require wiping a partially prepared host.
    if not (WORK/'stack').exists():
        user = input('Заменить доступ к GHCR? Логин GitHub [Enter — оставить как есть] > ').strip()
        if user:
            user = field(user, 'GitHub')
            token = password('Новый токен только для чтения образов >')
            (WORK/'registry').unlink(missing_ok=True)
            private_write(STATE/'registry.env', f'VOID_REGISTRY_USER={user}\nVOID_REGISTRY_TOKEN={token}\n')
    if APK.exists() and not (WORK/'services').exists():
        if input('Заменить токен чтения APK? [да/Нет] > ').strip().lower() == 'да':
            private_write(APK, password('Новый токен чтения APK >') + '\n')


def once(step, *args, **kwargs):
    mark = WORK/step
    if not mark.exists():
        print('·', step, flush=True)
        call(*args, **kwargs)
        private_write(mark, 'ok\n')


def deploy(revision):
    name = domain(next(line[7:] for line in (STATE/'server.env').read_text().splitlines()
                       if line.startswith('DOMAIN=')))
    once('host', 'bash', HERE/'host.sh')
    if (STATE/'registry.env').is_file() and not (WORK/'registry').exists():
        creds = dict(line.split('=', 1) for line in (STATE/'registry.env').read_text().splitlines())
        once('registry', 'docker', '--config', STATE/'docker', 'login', 'ghcr.io', '-u',
             creds['VOID_REGISTRY_USER'], '--password-stdin', input=creds['VOID_REGISTRY_TOKEN'].encode())
    once('stack', 'bash', HERE.parent/'install-autodeploy.sh', '--fresh', revision,
         env=dict(os.environ, INSTALL_DIR=str(OPS)))
    edge = HERE/'edge.sh'
    call('bash', edge, 'verify', name)
    once('services', 'bash', HERE/'operations.sh', *(['--apk'] if APK.exists() else []))
    call('moongame', 'integrity')
    for unit in ('moongame.service', 'moongame-autoupdate.timer', 'moongame-observer.service',
                 'moongame-resource-guard.timer', 'moongame-security-monitor.timer',
                 'moongame-host-access.timer', 'moongame-transport-renew.timer',
                 'averion-asset-refresh.timer', 'averion-witness.timer'):
        call('systemctl', 'is-active', '--quiet', unit)
    if APK.exists():
        call('systemctl', 'is-active', '--quiet', 'moongame-apk-publish.timer')
    call('bash', edge, 'open', name)
    # The timer may start immediately after installation. Keep updates paused until
    # every service has accepted the initial release and the ingress is healthy.
    env = STATE/'server.env'
    lines = env.read_text().splitlines()
    require([x for x in lines if x.startswith('AUTODEPLOY=')] in (['AUTODEPLOY=0'], ['AUTODEPLOY=1']),
            'Проверьте настройку AUTODEPLOY.')
    if 'AUTODEPLOY=0' in lines:
        private_write(env, '\n'.join('AUTODEPLOY=1' if x == 'AUTODEPLOY=0' else x for x in lines) + '\n')
    private_write(WORK/'complete', name + '\n')
    print('Игра запущена для плейтеста на https://' + name)
    print('Внешнее восстановление и публичный релиз требуют отдельной настройки.')


def main():
    if sys.argv[1:] in (['--plan'], ['--help'], ['-h']):
        print(PLAN)
        return
    require(len(sys.argv) == 1, 'Использование: python3 -I deploy/fresh/install.py [--plan]')
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
                      HOME='/root', LC_ALL='C.UTF-8', SYSTEMD_PAGER='cat', DEBIAN_FRONTEND='noninteractive')
    os.chdir(REPO)
    revision = require_host()
    with Path('/run/averion-fresh.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if os.path.lexists(WORK):
            resume_settings(revision)
        else:
            fresh()
            require_space(resume=False)
            print(PLAN)
            store_settings(revision)
        deploy(revision)


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(f'Этап остановлен ({exc.returncode}). Проверьте сообщение выше. Данные не удалены.')
    except BlockingIOError:
        sys.exit('Уже выполняется другая установка.')
    except (EOFError, KeyboardInterrupt):
        sys.exit('Установка прервана.')
    except (OSError, ValueError, StopIteration):
        sys.exit('Не удалось проверить файлы или настройки установки.')
