import type { Pool } from 'pg';
import type { MatchSummary } from '@void/protocol';

interface Candidate {
  match_id: string;
  map_id: 'ffa-14' | 'ffa-20';
  speed: number;
  explore: boolean;
  generation: number;
}

// Only curated text and typed match settings leave the server. Never include a
// player-supplied title, nickname or the contents of the public lobby response.
const charted = [
  [
    "Two neighbors offer you an alliance. They're already at war with each other. Who gets your reply first?",
    'Два соседа предлагают вам союз. Они уже воюют друг с другом. Кому ответите первым?',
  ],
  [
    'You can see the routes across the galaxy. Which one would you fight to keep open?',
    'Вы видите пути через галактику. За какой из них вы готовы сражаться?',
  ],
  [
    "You've found a shortcut to your rival's capital. Can you keep them from using it first?",
    'Вы нашли короткий путь к столице соперника. Успеете помешать ему воспользоваться тем же маршрутом?',
  ],
  [
    'A neighbor is buying up resources. Are they building a fleet or getting ready to sell at a profit?',
    'Сосед скупает ресурсы. Строит флот или готовится выгодно их перепродать?',
  ],
  [
    'You have time to send one order before work. Where does your fleet go?',
    'До работы есть время на один приказ. Куда отправите флот?',
  ],
  [
    'Pick a spot on the map where a small fleet could hold off a bigger one. Can you get there first?',
    'Найдите на карте место, где малый флот сдержит большой. Успеете занять его первым?',
  ],
  [
    'Your ally wants help on the far side of the galaxy. How much of your fleet stays home?',
    'Союзник просит помощи на другом конце галактики. Какую часть флота оставите дома?',
  ],
  [
    "Two rivals are fighting over a border system. What would you offer the one who's losing?",
    'Два соперника делят пограничную систему. Что предложите тому, кто проигрывает?',
  ],
  [
    'Your first trade could help a future rival build a fleet. What price makes that risk worthwhile?',
    'Первая сделка может помочь будущему сопернику построить флот. Какую цену запросите за такой риск?',
  ],
  [
    'You know where the routes lead. Your spies can help you decide which ones to take.',
    'Вы знаете, куда ведут маршруты. Шпионы помогут решить, каким путём идти.',
  ],
  [
    'A quiet border gives you time to invest in research. How long do you trust it to stay quiet?',
    'На границе тихо. Можно вложиться в исследования. Как долго, по-вашему, продлится затишье?',
  ],
  [
    'If you could secure one border through diplomacy, where would you send the ships that guarded it?',
    'Если договориться о мире на одной границе, куда отправите охранявшие её корабли?',
  ],
  [
    "You've got a long supply list and a short lunch break. What do you buy on the market first?",
    'Список нужных ресурсов длинный, обеденный перерыв короткий. Что купите на рынке первым?',
  ],
  [
    'The shortest route to a new province runs past a rival. Would you ask for passage before moving?',
    'Кратчайший путь в новую провинцию проходит мимо соперника. Попросите разрешения на проход заранее?',
  ],
  [
    'Your coalition is one good deal away from peace. Which province would you put on the table?',
    'Вашу коалицию от мира отделяет одна удачная сделка. Какую провинцию предложите на переговорах?',
  ],
];
const uncharted = [
  [
    'A ship reaches a new system and reveals more routes. Do you keep exploring or bring the fleet up behind it?',
    'Корабль открыл новые маршруты в соседней системе. Продолжите разведку или подтянете флот?',
  ],
  [
    'Your radar picks up a distant object. How far would you send your first ship into the unknown?',
    'Радар заметил далёкий объект. Как далеко отправите первый корабль в неизвестность?',
  ],
  [
    'The galaxy starts hidden. Would you send two ships in different directions or keep them together?',
    'В начале галактика скрыта. Отправите два корабля в разные стороны или оставите их вместе?',
  ],
  [
    "You make contact before you've explored your own border. What's the first message you send?",
    'Вы встретили соседа, ещё не изучив свою границу. Каким будет ваше первое сообщение?',
  ],
  [
    'How much of the map would you explore before committing to your first alliance?',
    'Какую часть карты вы разведаете, прежде чем вступить в первый союз?',
  ],
  [
    "You just found a route into another player's territory. How sure are you they've found it too?",
    'Вы нашли путь на территорию другого игрока. Как думаете, он тоже о нём знает?',
  ],
  [
    "Your ships can chart new routes while you're away. Which direction do you send them before bed?",
    'Пока вы спите, корабли могут открыть новые пути. Куда отправите их перед сном?',
  ],
  [
    'Your first scout finds a route to a neighbor. Do you send a greeting or keep exploring in silence?',
    'Разведчик нашёл путь к соседу. Поздороваетесь или продолжите разведку молча?',
  ],
  [
    'How far would you explore before sending a second ship to guard the way home?',
    'Как далеко зайдёте в разведке, прежде чем отправить второй корабль охранять путь домой?',
  ],
  [
    'A neighbor offers peace before you know how close their fleet is. Would you sign?',
    'Сосед предлагает мир, а вы ещё не знаете, где его флот. Подпишете договор?',
  ],
  [
    "A friend wants to explore together. Do you split the search or cover each other's ships?",
    'Друг предлагает вместе исследовать галактику. Разделитесь или будете прикрывать корабли друг друга?',
  ],
  [
    'You can chart a path one system at a time. What would make you stop exploring and start building defenses?',
    'Вы открываете путь от системы к системе. В какой момент займётесь обороной?',
  ],
  [
    'You spot another ship near the edge of radar range. Do you follow it or change course?',
    'На краю зоны радара появился чужой корабль. Последуете за ним или смените курс?',
  ],
  [
    'Your closest neighbor claims the next system is empty. Who gets to check?',
    'Ближайший сосед уверяет, что следующая система пуста. Кого отправите проверить?',
  ],
  [
    'The first route you discover leads away from home. How far would you send a lone ship?',
    'Первый открытый маршрут уводит от дома. Как далеко вы решитесь отправить корабль в одиночку?',
  ],
];

export function invitation(row: Candidate) {
  const { match_id: id, map_id: map, speed, explore, generation } = row;
  const hooks = explore ? uncharted : charted;
  // With alternating launches, the first 15 rooms of each size use disjoint hooks.
  const offset = map === 'ffa-14' ? 0 : explore ? 7 : 8;
  const index = (Math.floor((generation - 1) / 2) + offset) % hooks.length;
  const [en, ru] = hooks[index]!;
  const link = 'https://playaverion.com/game/' + id;
  const details = 'Averion: Galactic War · ' + map.toUpperCase() + ' · ×' + speed;
  const tags = explore ? '#4XGaming #SpaceStrategy' : '#StrategyGames #4X';
  return {
    id,
    text:
      en +
      '\n\n' +
      details +
      (explore ? ' · Exploration on' : ' · Charted map') +
      '\nJoin match ' +
      id +
      ' in your browser\n' +
      link +
      '\n' +
      tags,
    translation:
      ru +
      '\n\n' +
      details +
      (explore ? ' · С исследованием' : ' · Без исследования') +
      '\nВойти в партию ' +
      id +
      ' в браузере\n' +
      link +
      '\n' +
      tags,
  };
}

// A claim is durable BEFORE contacting Buffer. An ambiguous timeout needs
// reconciliation with the channel, never an automatic second share.
export async function nextInvite(pool: Pool, available: MatchSummary[], claim: boolean) {
  const rows = await pool.query<Candidate>(
    `SELECT r.match_id,r.map_id,r.speed,r.explore,r.generation
      FROM ffa_rotation r JOIN matches m ON m.id=r.match_id
      WHERE r.map_id IN ('ffa-14','ffa-20') AND r.phase='live'
        AND r.opened_at IS NOT NULL AND r.x_claimed_at IS NULL
        AND m.status='ongoing' AND m.creator_account_id IS NULL
        AND m.state->>'modeId' IS NULL AND m.state->>'mapId'=r.map_id
        AND (m.clock->>'timeScale')::numeric=r.speed
        AND COALESCE((m.state->'match'->>'darkFog')::boolean,false)=r.explore
        AND NOT EXISTS (SELECT 1 FROM ffa_rotation n WHERE n.map_id=r.map_id AND n.generation>r.generation)
      ORDER BY r.opened_at, r.match_id`,
  );
  for (const row of rows.rows) {
    const capacity = Number(row.map_id.slice(4));
    if (
      !available.some(
        (m) =>
          m.matchId === row.match_id &&
          m.mapId === row.map_id &&
          m.status === 'ongoing' &&
          m.entryOpen === true &&
          m.entryClosesInMs > 60_000 &&
          m.players.capacity === capacity &&
          m.players.seated < capacity &&
          !m.modeId &&
          !!m.rules.darkFog === row.explore &&
          m.rules.timeScale === row.speed,
      )
    )
      continue;
    const post = invitation(row);
    if (!claim) return post;
    const result = await pool.query(
      `UPDATE ffa_rotation r SET x_claimed_at=now()
       WHERE match_id=$1 AND phase='live' AND x_claimed_at IS NULL
         AND EXISTS (SELECT 1 FROM matches WHERE id=$1 AND status='ongoing')
         AND (SELECT count(*) FROM seats WHERE room=$1) < $2
         AND NOT EXISTS (SELECT 1 FROM ffa_rotation n WHERE n.map_id=r.map_id AND n.generation>r.generation)`,
      [row.match_id, capacity],
    );
    if (result.rowCount === 1) return post;
  }
  return null;
}

export async function confirmInvite(pool: Pool, id: string, postId: string) {
  if (!/^[0-9]{8}$/.test(id) || !/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) throw Error('E_INVITE_ID');
  const result = await pool.query(
    `UPDATE ffa_rotation SET x_post_id=$2 WHERE match_id=$1 AND x_claimed_at IS NOT NULL
       AND (x_post_id IS NULL OR x_post_id=$2)`,
    [id, postId],
  );
  if (result.rowCount !== 1) throw Error('E_INVITE_CLAIM');
}
