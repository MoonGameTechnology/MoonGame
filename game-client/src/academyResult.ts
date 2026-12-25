import economy from '../../data/metaEconomy.json';
import { tutorialShare, type AcademyAct } from '../../packages/protocol/src/training';
import { t } from '../../localization/runtime';
import { esc } from './format';
import { lessonTitle } from './lessonQualifications';

export interface SpaceDebrief {
  predictedDefense?: number;
  remainingDefense?: number;
  predictedAttack?: number;
  remainingAttack?: number;
}

function spaceReport(report?: SpaceDebrief): string {
  if (!report || report.predictedDefense === undefined || report.remainingDefense === undefined ||
    report.predictedAttack === undefined || report.remainingAttack === undefined) return '';
  return `<p>${esc(t('gw.space.debrief'))}<br>
    ${esc(t('build.cat.defense'))} · ${report.predictedDefense} / ${report.remainingDefense}<br>
    ${esc(t('cmd.engage'))} · ${report.predictedAttack} / ${report.remainingAttack}</p>`;
}

/** The act's result. `next` (ONB-19) is the recommended next act: its button is the main one,
 *  and the choice of acts stays as the second. */
export function showAcademyResult(
  act: AcademyAct,
  first: boolean,
  back: () => void,
  next?: { act: AcademyAct; go: () => void },
  report?: SpaceDebrief,
): void {
  const reward = tutorialShare(economy.medals, act);
  const items = [
    ['shop.tab.sovereigns', reward.sovereigns],
    ['end.rewards.warrants', reward.warrants],
    ['gw.xp', reward.xp],
  ] as const;
  const dialog = document.createElement('dialog');
  dialog.className = 'gw-lessons gw-completed';
  dialog.setAttribute('aria-labelledby', 'gw-victory');
  dialog.setAttribute('aria-describedby', 'gw-conclusion');
  dialog.innerHTML = `<header><small>${esc(t(lessonTitle(act)))}</small>
    <h2 id="gw-victory">${esc(t('gw.victory'))}</h2></header>
    <p id="gw-conclusion">${esc(t('gw.result.' + act))}</p>${spaceReport(report)}
    ${
      first
        ? `<h3>${esc(t('gw.first-reward'))}</h3><dl>${items
            .filter(([, n]) => n > 0)
            .map(([key, n]) => `<div><dt>${esc(t(key))}</dt><dd>+${n}</dd></div>`)
            .join('')}</dl><p>${esc(t('gw.currency-use'))}</p>`
        : `<p class="gw-repeat">${esc(t('gw.repeat-reward'))}</p>`
    }
    <div class="gw-result-acts">${
      next
        ? `<button type="button" class="gw-next" autofocus>${esc(t('gw.next-act', { name: t(lessonTitle(next.act)) }))}</button>`
        : ''
    }<button type="button" class="gw-back"${next ? '' : ' autofocus'}>${esc(t('gw.back-acts'))}</button>
    <button type="button" class="gw-menu">${esc(t('hud.main-menu'))}</button></div>`;
  let menu = false;
  dialog.querySelector<HTMLButtonElement>('.gw-menu')!.onclick = () => {
    menu = true;
    dialog.close();
  };
  let onward = false;
  dialog.querySelector<HTMLButtonElement>('.gw-back')!.onclick = () => dialog.close();
  const nextButton = dialog.querySelector<HTMLButtonElement>('.gw-next');
  if (nextButton)
    nextButton.onclick = () => {
      onward = true;
      dialog.close();
    };
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      if (menu) document.getElementById('tomenu')?.click();
      else if (onward && next) next.go();
      else back();
    },
    { once: true },
  );
  document.body.append(dialog);
  dialog.showModal();
}
