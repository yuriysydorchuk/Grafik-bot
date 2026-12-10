// Захист від автоперекладу браузера (12.2026). Перекладач Chrome загортає текстові вузли у <font> — React про це
// не знає і при наступному перемальовуванні пробує прибрати/вставити вузол у «старого» батька. Браузер кидає
// «Failed to execute 'removeChild' on 'Node'», і вся сторінка падає на екран помилки (у колеги з англійським
// інтерфейсом — тричі за три дні, щоразу одразу після генерації документів). Тут операція над вузлом, що вже
// не є дитиною цього батька, тихо пропускається: на екрані може лишитись застарілий перекладений шматок тексту,
// але сторінка працює. Відомий обхід для facebook/react#11538; ставиться до першого рендеру (main.tsx).
export function installDomGuard(): void {
  if (typeof Node !== "function" || !Node.prototype) return;
  const proto = Node.prototype as Node & { __grafikGuard?: boolean };
  if (proto.__grafikGuard) return;
  proto.__grafikGuard = true;
  const removeChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child instanceof Node && child.parentNode !== this) return child; // не-вузол — хай кидає рідну помилку DOM
    return removeChild.call(this, child) as T;
  };
  const insertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, ref: Node | null): T {
    // опорний вузол перекладач переніс у свою обгортку — ставимо новий вузол у кінець, щоб він не загубився
    if (ref instanceof Node && ref.parentNode !== this) return insertBefore.call(this, node, null) as T;
    return insertBefore.call(this, node, ref) as T;
  };
}
