import { beforeAll, describe, expect, it } from 'vitest';
import { setLocale } from '../../localization/runtime';
import { controlPanelHtml } from './controlPanel';

beforeAll(() => setLocale('ru'));

const names: Record<string, string> = { C: 'Терра', P1: 'Вега', P2: 'Альтаир' };
const name = (id: string): string => names[id] ?? id;

describe('список планет чипа «⊙ Планеты» (BAL-19)', () => {
  it('заголовок со счётом, правило числами и строка-кнопка на каждую планету', () => {
    const html = controlPanelHtml(
      { planets: 2, limit: 5, over: 0 },
      [
        { id: 'C', capital: true, controlled: true },
        { id: 'P1', capital: false, controlled: true },
      ],
      name,
      0.5,
    );
    expect(html).toContain('<b>Планеты 2/5</b>');
    expect(html).toContain('Под управлением 2 из 5 планет');
    expect(html).toContain('data-control-go="C"');
    expect(html).toContain('♜</i><span class="mp-name">Терра</span>');
    expect(html).toContain('⊙</i><span class="mp-name">Вега</span>');
    expect(html).not.toContain('Вне управления');
    expect(html.match(/На карте/g)).toHaveLength(2);
  });

  it('планета за лимитом помечена и подписана «Вне управления»', () => {
    const html = controlPanelHtml(
      { planets: 3, limit: 2, over: 1 },
      [
        { id: 'C', capital: true, controlled: true },
        { id: 'P1', capital: false, controlled: true },
        { id: 'P2', capital: false, controlled: false },
      ],
      name,
      0.5,
    );
    expect(html).toContain('вне управления 1');
    expect(html).toContain('<button type="button" class="mp-row out" data-control-go="P2">');
    expect(html).toContain('⊘</i><span class="mp-name">Альтаир</span><span class="mp-go">На карте</span><span class="mp-state">Вне управления</span>');
  });

  it('имя планеты экранируется', () => {
    const html = controlPanelHtml(
      { planets: 1, limit: 5, over: 0 },
      [{ id: 'C', capital: true, controlled: true }],
      () => '<b>x</b>',
      0.5,
    );
    expect(html).not.toContain('<b>x</b>');
  });
});
