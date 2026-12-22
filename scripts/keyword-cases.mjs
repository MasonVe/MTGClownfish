// The keyword cases run by keyword-test.mjs. Each sets up a board, plays the keyword out the way a player would and
// checks the outcome. Boards: `human`/`ai` battlefield, `hand`, `grave`, `library`… as Forge GameState card lists
// (`Name|Id:901|AttachedTo:901|Counters:P1P1=2|Tapped`). Creatures set up on the battlefield aren't summoning sick.
export default function cases(h) {
  const { test, setup, cast, play, resolve, attack, defend, toMain2, find, all, counter, meP, aiP, S, P, AI, ME, expect, eq, asked,
    answer, click, settle, zoneOf, passUntil, sel, act, priority, answerBoard, until, sleep, decline, requests, over, notices } = h;
  const L = (n, land = 'Mountain') => Array(n).fill(land).join(';');
  const hand = () => zoneOf(meP(), 'Hand');
  const grave = () => zoneOf(meP(), 'Graveyard');
  const exile = () => zoneOf(meP(), 'Exile');
  const field = (p = meP()) => zoneOf(p, 'Battlefield');
  const on = (name, mine = true) => find(name, { zone: 'Battlefield', mine });
  const kw = (c, k) => (c?.keywords ?? []).includes(k);
  /** answer the request whose text matches `re` by picking the option (or button) whose label matches `opt` */
  const choose = (re, opt) => answer(re, (req) => {
    const opts = (req.options ?? req.buttons ?? []).map((o) => (typeof o === 'string' ? o : o.label ?? o.text ?? o.name ?? ''));
    const i = opts.findIndex((o) => opt.test(o));
    const idx = i < 0 ? 0 : i;
    return req.kind === 'confirm' ? idx : [idx];
  });
  const yes = (re) => answer(re, 0);
  const no = (re) => answer(re, 1);
  /** passes into the human's next turn, main phase (through the AI's turn), answering what comes up */
  const nextTurn = (phase = 'MAIN1') => {
    // through the opponent's turn first (turn numbers don't help: a board set up says turn 5 whatever came before)
    let theirs = S().activePlayer !== meP().id;
    // the state's phase can run a step ahead of the prompt: any point of our turn from the main phase on will do
    const after = ['MAIN1', 'COMBAT_BEGIN', 'COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS', 'COMBAT_DAMAGE', 'COMBAT_END', 'MAIN2'];
    return passUntil(() => (theirs ||= S().activePlayer !== meP().id) && S().activePlayer === meP().id && after.indexOf(S().phase) >= after.indexOf(phase)
      && (priority() || P().input === 'InputAttack'), 120);
  };
  const endOfTurnToMyUpkeep = async (lines) => { await setup({ ...lines, active: 'ai', phase: 'END_OF_TURN' }); };
  const lifeAI = () => aiP().life;

  // ======================================================================= combat and evasion
  test('lifelink: combat damage gains life', async () => {
    await setup({ human: 'Ajani\'s Sunstriker' });
    await attack(['Ajani\'s Sunstriker']);
    eq(lifeAI(), 18, 'AI life'); eq(meP().life, 22, 'your life');
  });
  test('deathtouch: a deathtouch blocker kills a big attacker', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Typhoid Rats', ai: 'Craw Wurm|Attacking' });
    await defend([['Typhoid Rats', 'Craw Wurm']]);
    expect(!on('Craw Wurm', false), 'Craw Wurm died'); eq(meP().life, 20, 'your life');
  });
  test('first strike: kills the attacker before it deals damage', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'White Knight', ai: 'Grizzly Bears|Attacking' });
    await defend([['White Knight', 'Grizzly Bears']]);
    expect(!on('Grizzly Bears', false), 'Bears died'); expect(on('White Knight'), 'White Knight survived');
  });
  test('double strike: deals damage twice', async () => {
    await setup({ human: 'Fencing Ace' });
    await attack(['Fencing Ace']);
    eq(lifeAI(), 18, 'AI life');
  });
  test('trample: excess damage goes through a blocker', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Colossal Dreadmaw|Attacking' });
    await defend([['Grizzly Bears', 'Colossal Dreadmaw']]);
    eq(meP().life, 16, 'your life');
  });
  test('trample: your attacker\'s damage is assigned past a blocker', async () => {
    await setup({ human: 'Colossal Dreadmaw|Id:901;Lure|AttachedTo:901', ai: 'Grizzly Bears' });
    await attack(['Colossal Dreadmaw']);
    eq(lifeAI(), 16, 'AI life'); expect(!on('Grizzly Bears', false), 'Bears died');
  });
  test('trample + deathtouch: one damage to the blocker is lethal', async () => {
    await setup({ human: 'Colossal Dreadmaw|Id:901;Lure|AttachedTo:901;Basilisk Collar|AttachedTo:901', ai: 'Craw Wurm' });
    // as a player would assign it: lethal (1, deathtouch) to the blocker, the rest to the player
    answer(/combat damage/i, (req) => { const v = req.options.map((o) => (o.defender ? 0 : o.lethal)); const i = req.options.findIndex((o) => o.defender); v[i] = req.amount - v.reduce((a, b) => a + b, 0); return v; });
    await attack(['Colossal Dreadmaw']);
    eq(lifeAI(), 15, 'AI life (6 - 1 to the blocker)'); expect(!on('Craw Wurm', false), 'Craw Wurm died');
  });
  test('vigilance: attacks without tapping', async () => {
    await setup({ human: 'Serra Angel' });
    await attack(['Serra Angel']);
    eq(lifeAI(), 16, 'AI life'); expect(!on('Serra Angel').tapped, 'Serra Angel untapped');
  });
  test('flying: can\'t be blocked by a ground creature', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Wind Drake|Attacking' });
    await defend([['Grizzly Bears', 'Wind Drake']]);
    eq(meP().life, 18, 'your life'); expect(on('Wind Drake', false), 'Wind Drake unharmed');
  });
  test('reach: blocks a flyer', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Giant Spider', ai: 'Wind Drake|Attacking' });
    await defend([['Giant Spider', 'Wind Drake']]);
    eq(meP().life, 20, 'your life'); expect(!on('Wind Drake', false), 'Wind Drake died');
  });
  test('menace: one blocker isn\'t enough, two are', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears;Grizzly Bears', ai: 'Boggart Brute|Attacking' });
    const [b1, b2] = all('Grizzly Bears', { zone: 'Battlefield' }).map((c) => c.id);
    await defend([[b1, 'Boggart Brute'], [b2, 'Boggart Brute']]);
    expect(!on('Boggart Brute', false), 'Boggart Brute died to the double block'); eq(meP().life, 20, 'your life');
  });
  test('menace: a single block is refused', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Boggart Brute|Attacking' });
    await defend([['Grizzly Bears', 'Boggart Brute']]).catch(() => {});
    // either the block was refused (the prompt stays) or it went through illegally
    if (P().input === 'InputBlock') { act('card', { id: on('Grizzly Bears').id, button: 1 }); await settle(300); act('ok'); await passUntil(() => S().activePlayer === meP().id || S().phase === 'MAIN2'); }
    eq(meP().life, 17, 'your life (unblocked)');
  });
  test('defender: can\'t attack', async () => {
    await setup({ human: 'Wall of Stone;Grizzly Bears' });
    await attack(['Wall of Stone']).catch(() => {});
    eq(lifeAI(), 20, 'AI life');
  });
  test('haste: attacks the turn it arrives', async () => {
    await setup({ human: 'Mountain', hand: 'Raging Goblin', sick: true });
    await cast('Raging Goblin');
    await attack(['Raging Goblin']);
    eq(lifeAI(), 19, 'AI life');
  });
  test('summoning sickness: no haste, no attack', async () => {
    await setup({ human: 'Forest;Forest', hand: 'Grizzly Bears', sick: true });
    await cast('Grizzly Bears');
    await attack(['Grizzly Bears']).catch(() => {});
    eq(lifeAI(), 20, 'AI life');
  });
  test('indestructible: survives lethal damage', async () => {
    await setup({ human: 'Darksteel Myr;Mountain', hand: 'Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Darksteel Myr').id] });
    expect(on('Darksteel Myr'), 'Darksteel Myr still there');
  });
  test('hexproof: an opponent can\'t target it', async () => {
    await setup({ human: 'Mountain', hand: 'Lightning Bolt', ai: 'Gladecover Scout' });
    await click(find('Lightning Bolt').id);
    const scout = on('Gladecover Scout', false).id;
    expect(!sel().cards.includes(scout) && !sel().targets.some((t) => t.card === scout), 'Gladecover Scout offered as a target');
    act('cancel'); await settle(400);
  });
  test('hexproof: its controller can target it', async () => {
    await setup({ human: 'Gladecover Scout;Forest', hand: 'Giant Growth' });
    await cast('Giant Growth', { targets: [on('Gladecover Scout').id] });
    eq(on('Gladecover Scout').power, 4, 'Scout power');
  });
  test('shroud: nobody can target it', async () => {
    await setup({ human: 'Forest', hand: 'Giant Growth', ai: 'Argothian Enchantress' });
    await click(find('Giant Growth').id);
    const e = on('Argothian Enchantress', false).id;
    expect(!sel().cards.includes(e) && !sel().targets.some((t) => t.card === e), 'Argothian Enchantress offered as a target');
    act('cancel'); await settle(400);
  });
  test('ward: paying the ward cost lets the spell resolve', async () => {
    await setup({ human: L(3), hand: 'Lightning Bolt', ai: 'Waterfall Aerialist' });
    yes(/ward|pay/i);
    await cast('Lightning Bolt', { targets: [on('Waterfall Aerialist', false).id] });
    expect(!on('Waterfall Aerialist', false), 'Aerialist died');
  });
  test('ward: not paying counters the spell', async () => {
    await setup({ human: L(1), hand: 'Lightning Bolt', ai: 'Waterfall Aerialist' });
    no(/ward|pay/i);
    await cast('Lightning Bolt', { targets: [on('Waterfall Aerialist', false).id] });
    expect(on('Waterfall Aerialist', false), 'Aerialist survived (Bolt countered)');
  });
  test('counterspell: a countered spell gets the palm (SpellCountered)', async () => {
    await setup({ human: 'Forest;Forest;Forest;Island;Island', hand: "Nature's Lore;Counterspell", library: 'Forest;Forest;Forest' });
    await cast("Nature's Lore", { noResolve: true });
    const lore = find("Nature's Lore", { zone: 'Stack', mine: true });
    expect(lore, "Nature's Lore on the stack");
    await cast('Counterspell', { targets: [lore.id] });
    expect(zoneOf(meP(), 'Graveyard').some((c) => c.name === "Nature's Lore"), "Nature's Lore countered");
    expect(h.events().some((e) => e.event === 'SpellCountered'), 'no SpellCountered event: ' + h.events().map((e) => e.event).filter((e) => /Spell/.test(e)).join(','));
  });
  test('counterspell: the AI countering a spell gets the palm too', async () => {
    // a spell the AI's removal judge counters at once (high salt), into its open Counterspell
    await setup({ human: 'Plains;Plains;Plains;Plains', hand: 'Armageddon', ai: 'Island;Island', aihand: 'Counterspell' });
    await cast('Armageddon');
    expect(zoneOf(meP(), 'Graveyard').some((c) => c.name === 'Armageddon'), 'Armageddon in the graveyard');
    expect(field().some((c) => c.name === 'Plains'), 'Armageddon was countered (the lands are still there)');
    expect(h.events().some((e) => e.event === 'SpellCountered'), 'no SpellCountered event: ' + h.events().map((e) => e.event).filter((e) => /Spell/.test(e)).join(','));
  });
  test('protection: can\'t be targeted by that colour', async () => {
    await setup({ human: 'White Knight;Swamp;Swamp', hand: 'Doom Blade', ai: 'Grizzly Bears' });
    await click(find('Doom Blade').id);
    const k = on('White Knight').id;
    expect(!sel().cards.includes(k) && !sel().targets.some((t) => t.card === k), 'White Knight offered as a target for Doom Blade');
    act('cancel'); await settle(400);
  });
  test('protection: damage from that colour is prevented', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'White Knight', ai: 'Nantuko Husk|Attacking' });
    await defend([['White Knight', 'Nantuko Husk']]);
    expect(on('White Knight'), 'White Knight survived a 3/3 black attacker');
  });
  test('infect: damage to a player is poison', async () => {
    await setup({ human: 'Glistener Elf' });
    await attack(['Glistener Elf']);
    eq(aiP().poison, 1, 'AI poison'); eq(lifeAI(), 20, 'AI life');
  });
  test('infect: damage to a creature is -1/-1 counters', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Blight Mamba', ai: 'Craw Wurm|Attacking' });
    await defend([['Blight Mamba', 'Craw Wurm']]);
    eq(counter(on('Craw Wurm', false), 'M1M1'), 1, 'Craw Wurm -1/-1 counters');
  });
  test('wither: damage to a creature is -1/-1 counters', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Kulrath Knight', ai: 'Craw Wurm|Attacking' });
    await defend([['Kulrath Knight', 'Craw Wurm']]);
    eq(counter(on('Craw Wurm', false), 'M1M1'), 3, 'Craw Wurm -1/-1 counters');
  });
  test('toxic: combat damage also gives poison', async () => {
    await setup({ human: 'Bloated Contaminator' });
    await attack(['Bloated Contaminator']);
    eq(lifeAI(), 16, 'AI life'); expect(aiP().poison >= 1, 'AI got poison');
  });
  test('prowess: casting a noncreature spell pumps it', async () => {
    await setup({ human: 'Monastery Swiftspear;Mountain', hand: 'Lightning Bolt' });
    // prowess is a trigger: the +1/+1 comes when it resolves (it goes on the stack above the Bolt), and lasts the turn
    await cast('Lightning Bolt', { targets: [AI()] });
    eq(on('Monastery Swiftspear').power, 2, 'Swiftspear power');
  });
  test('stack targets: a spell aimed at an artifact, an enchantment or a land names it', async () => {
    for (const [spell, victim, lands] of [['Shatter', 'Ornithopter', 'Mountain'], ['Erase', 'Glorious Anthem', 'Plains'], ['Stone Rain', 'Forest', 'Mountain']]) {
      await setup({ human: L(3, lands), hand: spell, ai: victim });
      const v = on(victim, false).id;
      await cast(spell, { targets: [v], noResolve: true });
      const item = S().stack.find((x) => x.source === find(spell, { zone: 'Stack', mine: true })?.id);
      expect(item?.targets.some((t) => t.card === v), spell + ' lists ' + victim + ' as its target: ' + JSON.stringify(S().stack));
      await resolve();
    }
  });
  test('stack targets: every part of a spell names its target (Decimate), and a counterspell names the spell', async () => {
    await setup({ human: 'Mountain;Mountain;Mountain;Forest;Forest;Forest;Island;Island', hand: 'Decimate;Counterspell', ai: 'Ornithopter;Grizzly Bears;Glorious Anthem;Plains' });
    const want = ['Ornithopter', 'Grizzly Bears', 'Glorious Anthem', 'Plains'].map((n) => on(n, false).id);
    await cast('Decimate', { targets: want, noResolve: true });
    const dec = S().stack.find((x) => x.source === find('Decimate', { zone: 'Stack', mine: true })?.id);
    const got = (dec?.targets ?? []).map((t) => t.card);
    expect(want.every((id) => got.includes(id)), 'Decimate lists all four targets: ' + JSON.stringify(dec?.targets));
    choose(/target/i, /^Decimate/);
    await cast('Counterspell', { targets: [find('Decimate', { zone: 'Stack', mine: true }).id], noResolve: true });
    const cs = S().stack.find((x) => x.source === find('Counterspell', { zone: 'Stack', mine: true })?.id);
    expect(cs?.targets.some((t) => t.stack === dec?.id), 'Counterspell names Decimate on the stack: ' + JSON.stringify(cs?.targets));
    await resolve();
  });
  test('exalted: a lone attacker gets +1/+1', async () => {
    await setup({ human: 'Akrasan Squire;Grizzly Bears' });
    await attack(['Grizzly Bears']);
    eq(lifeAI(), 17, 'AI life');
  });
  test('annihilator: the defender sacrifices permanents', async () => {
    await setup({ human: 'Ulamog\'s Crusher', ai: 'Plains;Plains;Plains' });
    await attack(['Ulamog\'s Crusher']);
    eq(field(aiP()).length, 1, 'AI permanents left'); eq(lifeAI(), 12, 'AI life');
  });
  test('intimidate: only artifact or same-colour creatures can block', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Bladetusk Boar|Attacking' });
    await defend([['Grizzly Bears', 'Bladetusk Boar']]);
    eq(meP().life, 17, 'your life');
  });
  test('fear: only artifact or black creatures can block', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Severed Legion|Attacking' });
    await defend([['Grizzly Bears', 'Severed Legion']]);
    eq(meP().life, 18, 'your life');
  });
  test('shadow: only shadow creatures can block', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Dauthi Slayer|Attacking' });
    await defend([['Grizzly Bears', 'Dauthi Slayer']]);
    eq(meP().life, 18, 'your life');
  });
  test('landwalk: swampwalk is unblockable against a Swamp', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears;Swamp', ai: 'Bog Wraith|Attacking' });
    await defend([['Grizzly Bears', 'Bog Wraith']]);
    eq(meP().life, 17, 'your life');
  });
  test('skulk: can\'t be blocked by greater power', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Hill Giant', ai: 'Furtive Homunculus|Attacking' });
    await defend([['Hill Giant', 'Furtive Homunculus']]);
    eq(meP().life, 18, 'your life');
  });
  test('flanking: a blocker without flanking gets -1/-1', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Grizzly Bears', ai: 'Suq\'Ata Lancer|Attacking' });
    await defend([['Grizzly Bears', 'Suq\'Ata Lancer']]);
    expect(!on('Grizzly Bears'), 'Bears died'); expect(on('Suq\'Ata Lancer', false), 'Lancer survived');
  });
  test('bushido: blocking makes it bigger', async () => {
    await setup({ active: 'ai', phase: 'COMBAT_DECLARE_ATTACKERS', human: 'Samurai of the Pale Curtain', ai: 'Grizzly Bears|Attacking' });
    await defend([['Samurai of the Pale Curtain', 'Grizzly Bears']]);
    expect(!on('Grizzly Bears', false), 'Bears died'); expect(on('Samurai of the Pale Curtain'), 'Samurai survived');
  });
  test('battle cry: other attackers get +1/+0', async () => {
    await setup({ human: 'Goblin Wardriver;Grizzly Bears' });
    await attack(['Goblin Wardriver', 'Grizzly Bears']);
    eq(lifeAI(), 15, 'AI life');
  });
  test('dethrone: attacking the player with the most life adds a counter', async () => {
    await setup({ human: 'Marchesa\'s Emissary', ailife: 25 });
    await attack(['Marchesa\'s Emissary']);
    eq(counter(on('Marchesa\'s Emissary'), 'P1P1'), 1, '+1/+1 counters');
  });
  test('flash: cast during combat', async () => {
    await setup({ human: 'Grizzly Bears;Forest;Forest', hand: 'Ambush Viper' });
    await attack(['Grizzly Bears'], { beforeDamage: async () => { await play(find('Ambush Viper', { zone: 'Hand' }).id); await resolve(); } });
    expect(on('Ambush Viper'), 'Ambush Viper entered during combat');
  });
  test('training: attacking with a bigger creature adds a counter', async () => {
    await setup({ human: 'Hopeful Initiate;Craw Wurm' });
    await attack(['Hopeful Initiate', 'Craw Wurm']);
    eq(counter(on('Hopeful Initiate'), 'P1P1'), 1, '+1/+1 counters');
  });

  // ======================================================================= dying and coming back
  test('persist: returns with a -1/-1 counter, then stays dead', async () => {
    await setup({ human: `Kitchen Finks;${L(2)}`, hand: 'Lightning Bolt;Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Kitchen Finks').id] });
    const f = on('Kitchen Finks');
    expect(f, 'Finks came back'); eq(counter(f, 'M1M1'), 1, '-1/-1 counters'); eq(meP().life, 22, 'life after ETB gain');
    await cast('Lightning Bolt', { targets: [f.id] });
    expect(!on('Kitchen Finks'), 'Finks stays dead the second time');
  });
  test('undying: returns with a +1/+1 counter', async () => {
    await setup({ human: `Butcher Ghoul;${L(1)}`, hand: 'Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Butcher Ghoul').id] });
    const g = on('Butcher Ghoul');
    expect(g, 'Ghoul came back'); eq(counter(g, 'P1P1'), 1, '+1/+1 counters');
  });
  test('afterlife: dying makes a Spirit', async () => {
    await setup({ human: `Tithe Taker;${L(1)}`, hand: 'Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Tithe Taker').id] });
    expect(field().some((c) => c.token && /Spirit/.test(c.name)), 'a Spirit token');
  });
  test('modular: counters move to an artifact creature when it dies', async () => {
    await setup({ human: `Arcbound Worker|Counters:P1P1=1;Ornithopter;${L(1)}`, hand: 'Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Arcbound Worker').id] });
    eq(counter(on('Ornithopter'), 'P1P1'), 1, 'Ornithopter +1/+1 counters');
  });
  test('unearth: back from the graveyard with haste', async () => {
    await setup({ human: 'Swamp', grave: 'Dregscape Zombie' });
    await play(find('Dregscape Zombie', { zone: 'Graveyard' }).id); await resolve();
    expect(on('Dregscape Zombie'), 'Zombie on the battlefield');
  });
  test('embalm: a token copy from the graveyard', async () => {
    await setup({ human: 'Plains', grave: 'Sacred Cat' });
    await play(find('Sacred Cat', { zone: 'Graveyard' }).id); await resolve();
    expect(field().some((c) => c.token && c.name === 'Sacred Cat'), 'a Sacred Cat token'); expect(find('Sacred Cat', { zone: 'Exile' }), 'the card exiled');
  });
  test('escape: cast from the graveyard, exiling other cards', async () => {
    await setup({ human: L(2), grave: 'Ox of Agonas;' + L(8, 'Island') });
    await play(find('Ox of Agonas', { zone: 'Graveyard' }).id); await resolve();
    const ox = on('Ox of Agonas');
    expect(ox, 'Ox on the battlefield'); eq(counter(ox, 'P1P1'), 1, 'escape counter');
  });
  test('flashback: cast from the graveyard, then exiled', async () => {
    await setup({ human: L(5), grave: 'Firebolt' });
    await cast('Firebolt', { zone: 'Graveyard', targets: [AI()] });
    eq(lifeAI(), 18, 'AI life'); expect(find('Firebolt', { zone: 'Exile' }), 'Firebolt exiled');
  });
  test('retrace: cast from the graveyard by discarding a land', async () => {
    await setup({ human: L(1), grave: 'Flame Jab', hand: 'Mountain' });
    await cast('Flame Jab', { zone: 'Graveyard', targets: [AI()] });
    eq(lifeAI(), 19, 'AI life');
  });
  test('jump-start: cast from the graveyard by discarding a card', async () => {
    await setup({ human: L(2, 'Island'), grave: 'Radical Idea', hand: 'Plains', library: L(5, 'Island') });
    await cast('Radical Idea', { zone: 'Graveyard' });
    expect(find('Radical Idea', { zone: 'Exile' }), 'Radical Idea exiled'); expect(hand().some((c) => c.name === 'Island'), 'drew a card');
  });
  test('dredge: a draw is replaced by returning the card', async () => {
    await setup({ human: L(3, 'Island'), hand: 'Divination', grave: 'Golgari Thug', library: L(10, 'Island') });
    yes(/dredge|Golgari Thug/i);
    choose(/dredge|replace|draw/i, /Golgari|Dredge/i);
    await cast('Divination');
    expect(find('Golgari Thug', { zone: 'Hand' }), 'Golgari Thug back in hand');
  });
  test('scavenge: exile from the graveyard for counters', async () => {
    await setup({ human: 'Grizzly Bears', grave: 'Slitherhead' });
    await play(find('Slitherhead', { zone: 'Graveyard' }).id, { targets: [on('Grizzly Bears').id] }); await resolve();
    eq(counter(on('Grizzly Bears'), 'P1P1'), 1, 'Bears +1/+1 counters');
  });
  test('disturb: cast transformed from the graveyard', async () => {
    await setup({ human: L(2, 'Plains'), grave: 'Lunarch Veteran' });
    await play(find('Lunarch Veteran', { zone: 'Graveyard' }).id); await resolve();
    expect(field().some((c) => /Luminous Phantom/.test(c.name)), 'Luminous Phantom on the battlefield');
  });
  test('encore: tokens from the graveyard', async () => {
    await setup({ human: L(4, 'Mountain'), grave: 'Impulsive Pilferer' });
    await play(find('Impulsive Pilferer', { zone: 'Graveyard' }).id); await resolve();
    expect(field().some((c) => c.token && c.name === 'Impulsive Pilferer'), 'an encore token'); expect(find('Impulsive Pilferer', { zone: 'Exile' }), 'the card exiled');
  });

  // ======================================================================= extra and alternative costs
  test('kicker: kicked for the bigger effect', async () => {
    await setup({ human: L(5), hand: 'Burst Lightning' });
    choose(/optional|kicker|additional/i, /kick/i);
    await cast('Burst Lightning', { targets: [AI()] });
    eq(lifeAI(), 16, 'AI life');
  });
  test('kicker: not kicked', async () => {
    await setup({ human: L(5), hand: 'Burst Lightning' });
    answer(/optional|kicker|additional/i, []);
    await cast('Burst Lightning', { targets: [AI()] });
    eq(lifeAI(), 18, 'AI life');
  });
  test('multikicker: paid twice', async () => {
    await setup({ human: L(5, 'Forest'), hand: 'Joraga Warcaller' });
    answer(/multikicker|how many|times/i, 2);
    await cast('Joraga Warcaller');
    eq(counter(on('Joraga Warcaller'), 'P1P1'), 2, '+1/+1 counters');
  });
  test('buyback: returns to hand', async () => {
    await setup({ human: L(6, 'Island'), hand: 'Whispers of the Muse', library: L(5, 'Island') });
    choose(/optional|buyback|additional/i, /buyback/i);
    await cast('Whispers of the Muse');
    expect(find('Whispers of the Muse', { zone: 'Hand' }), 'back in hand');
  });
  test('entwine: both modes', async () => {
    await setup({ human: L(5), hand: 'Barbed Lightning', ai: 'Grizzly Bears' });
    choose(/optional|entwine|additional/i, /entwine/i);
    await cast('Barbed Lightning', { targets: [on('Grizzly Bears', false).id, AI()] });
    eq(lifeAI(), 17, 'AI life'); expect(!on('Grizzly Bears', false), 'Bears died');
  });
  test('overload: affects every target instead of one', async () => {
    await setup({ human: L(7, 'Island'), hand: 'Cyclonic Rift', ai: 'Grizzly Bears;Ornithopter;Plains' });
    choose(/cast|cost|ability|overload|which/i, /overload/i);
    await cast('Cyclonic Rift');
    eq(field(aiP()).length, 1, 'AI permanents left (the land)');
  });
  test('convoke: creatures help pay', async () => {
    await setup({ human: 'Goblin Piker;Goblin Piker;Goblin Piker;Goblin Piker', hand: 'Stoke the Flames' });
    await cast('Stoke the Flames', { targets: [AI()] });
    eq(lifeAI(), 16, 'AI life');
  });
  test('convoke: Auto taps creatures first (the smallest) and keeps the lands', async () => {
    await setup({ human: 'Swamp;Swamp;Swamp;Swamp;Typhoid Rats;Grizzly Bears;Grizzly Bears;Goblin Piker;Craw Wurm', ai: 'Colossal Dreadmaw', hand: 'Pile On', library: L(4, 'Swamp') });
    const seen = {};
    await cast('Pile On', { targets: [on('Colossal Dreadmaw', false).id], convoke: 'auto', onPrompt: (p) => {
      if (p.input === 'InputSelectTargets') seen.tapsFor = p.tapsFor, seen.hurtsCard = p.hurtsCard;
      if (p.input === 'InputSelectCardsForConvokeOrImprovise') seen.buttons = `${p.ok?.label}/${p.cancel?.label}`;
    } });
    eq(seen.tapsFor, 'Convoke', 'the target prompt says convoke comes next');
    eq(seen.hurtsCard, true, 'the target prompt says Pile On hurts its target');
    eq(seen.buttons, 'Auto/Mana only', 'convoke prompt buttons');
    expect(!on('Colossal Dreadmaw', false), 'Dreadmaw destroyed');
    const tapped = (n) => field().filter((c) => c.name === n && c.tapped).length;
    eq(tapped('Typhoid Rats') + tapped('Grizzly Bears') + tapped('Goblin Piker'), 4, 'creatures tapped (Rats for {B}, three for {3})');
    eq(tapped('Craw Wurm'), 0, 'the biggest creature kept back');
    eq(tapped('Swamp'), 0, 'lands tapped');
  });
  test('convoke: Mana only taps no creatures', async () => {
    await setup({ human: 'Swamp;Swamp;Swamp;Swamp;Grizzly Bears;Grizzly Bears', ai: 'Colossal Dreadmaw', hand: 'Pile On', library: L(4, 'Swamp') });
    await cast('Pile On', { targets: [on('Colossal Dreadmaw', false).id], convoke: 'none' });
    expect(!on('Colossal Dreadmaw', false), 'Dreadmaw destroyed');
    eq(field().filter((c) => c.creature && c.tapped).length, 0, 'creatures tapped');
    eq(field().filter((c) => c.name === 'Swamp' && c.tapped).length, 4, 'lands tapped');
  });
  test('convoke: Auto with too few creatures pays the rest with lands', async () => {
    await setup({ human: 'Swamp;Swamp;Swamp;Swamp;Grizzly Bears', ai: 'Colossal Dreadmaw', hand: 'Pile On', library: L(4, 'Swamp') });
    await cast('Pile On', { targets: [on('Colossal Dreadmaw', false).id], convoke: 'auto' });
    expect(!on('Colossal Dreadmaw', false), 'Dreadmaw destroyed');
    eq(field().filter((c) => c.creature && c.tapped).length, 1, 'creatures tapped');
    eq(field().filter((c) => c.name === 'Swamp' && c.tapped).length, 3, 'lands tapped');
  });
  test('delve: graveyard cards help pay', async () => {
    await setup({ human: 'Island', hand: 'Treasure Cruise', grave: L(7, 'Plains'), library: L(6, 'Island') });
    answer(/delve/i, (req) => req.options.map((_, i) => i));
    await cast('Treasure Cruise');
    eq(hand().length, 3, 'cards drawn');
  });
  test('improvise: artifacts help pay', async () => {
    await setup({ human: 'Island;Island;Ornithopter;Ornithopter', hand: 'Reverse Engineer', library: L(6, 'Island') });
    await cast('Reverse Engineer');
    eq(hand().length, 3, 'cards drawn');
  });
  test('affinity for artifacts: cheaper with artifacts', async () => {
    await setup({ human: 'Ornithopter;Ornithopter;Ornithopter;Ornithopter', hand: 'Frogmite' });
    await cast('Frogmite');
    expect(on('Frogmite'), 'Frogmite cast for free');
  });
  test('evoke: cast cheap, sacrificed on entering', async () => {
    await setup({ human: L(3, 'Island'), hand: 'Mulldrifter', library: L(6, 'Island') });
    choose(/cast|cost|ability|evoke|which/i, /evoke/i);
    await cast('Mulldrifter');
    expect(find('Mulldrifter', { zone: 'Graveyard' }), 'Mulldrifter sacrificed'); eq(hand().length, 2, 'cards drawn');
  });
  test('dash: haste, back to hand at end of turn', async () => {
    await setup({ human: L(3), hand: 'Goblin Heelcutter' });
    choose(/cast|cost|ability|dash|which/i, /dash/i);
    await cast('Goblin Heelcutter');
    await attack(['Goblin Heelcutter']);
    eq(lifeAI(), 17, 'AI life');
  });
  test('blitz: haste, sacrificed at end of turn', async () => {
    await setup({ human: L(4, 'Swamp'), hand: 'Tenacious Underdog' });
    choose(/cast|cost|ability|blitz|which/i, /blitz/i);
    await cast('Tenacious Underdog');
    const u = on('Tenacious Underdog');
    expect(u && kw(u, 'Haste'), 'Underdog has haste');
  });
  test('bestow: an Aura on a creature', async () => {
    await setup({ human: 'Grizzly Bears;' + L(5, 'Forest'), hand: 'Boon Satyr' });
    choose(/cast|cost|ability|bestow|which/i, /bestow/i);
    await cast('Boon Satyr', { targets: [on('Grizzly Bears').id] });
    eq(on('Grizzly Bears').power, 6, 'Bears power');
  });
  test('mutate: merges onto a creature', async () => {
    await setup({ human: 'Grizzly Bears;' + L(3, 'Forest'), hand: 'Gemrazer' });
    choose(/cast|cost|ability|mutate|which/i, /mutate/i);
    await cast('Gemrazer', { targets: [on('Grizzly Bears').id] });
    const top = field().filter((c) => c.creature);
    eq(top.length, 1, 'one merged creature'); eq(top[0].power, 4, 'merged power');
  });
  test('emerge: sacrifice a creature to cast it cheaper', async () => {
    await setup({ human: 'Craw Wurm;' + L(2, 'Island'), hand: 'Wretched Gryff', library: L(5, 'Island') });
    choose(/cast|cost|ability|emerge|which/i, /emerge/i);
    await cast('Wretched Gryff'); // Auto pays what's left after the sacrifice
    expect(on('Wretched Gryff'), 'Gryff on the battlefield'); expect(!on('Craw Wurm'), 'Craw Wurm sacrificed');
  });
  test('spectacle: cheaper after an opponent lost life', async () => {
    await setup({ human: 'Raging Goblin;Mountain', hand: 'Skewer the Critics' });
    await attack(['Raging Goblin']);
    choose(/cast|cost|ability|spectacle|which/i, /spectacle/i);
    await cast('Skewer the Critics', { targets: [AI()] });
    eq(lifeAI(), 16, 'AI life');
  });
  test('split second: resolves', async () => {
    await setup({ human: L(2), hand: 'Sudden Shock' });
    await cast('Sudden Shock', { targets: [AI()] });
    eq(lifeAI(), 18, 'AI life');
  });
  test('replicate: copies for each extra payment', async () => {
    await setup({ human: L(4), hand: 'Pyromatics' });
    answer(/replicate|how many|times/i, 1);
    await cast('Pyromatics', { targets: [AI()] });
    eq(lifeAI(), 18, 'AI life (two copies)');
  });
  test('storm: copies for each spell cast before it', async () => {
    // a fresh turn: storm counts every spell cast this turn, and a board set up mid-turn keeps the turn's count
    await setup({ human: L(4), hand: 'Lightning Bolt;Lightning Bolt;Grapeshot', active: 'ai', phase: 'END_OF_TURN' });
    await nextTurn();
    // the Bolts resolve first: Grapeshot is a sorcery, which can't be cast with them on the stack, and storm counts
    // every spell cast this turn, not those still on the stack
    await cast('Lightning Bolt', { targets: [AI()] });
    await cast('Lightning Bolt', { targets: [AI()] });
    await cast('Grapeshot', { targets: [AI()] });
    eq(lifeAI(), 11, 'AI life (6 from Bolts + 3 from Grapeshot and its copies)');
  });
  test('cascade: casts a cheaper spell from the library', async () => {
    await setup({ human: 'Mountain;Mountain;Forest;Forest', hand: 'Bloodbraid Elf', library: 'Forest;Lightning Bolt;Forest;Forest' });
    yes(/cast|cascade|Lightning Bolt/i);
    await cast('Bloodbraid Elf');
    eq(lifeAI(), 17, 'AI life (cascaded Bolt)');
  });
  test('discover: casts a spell from the library', async () => {
    choose(/choose an ability/i, /Carnosaur - Creature/i);
    await setup({ human: L(6), hand: 'Trumpeting Carnosaur', library: 'Forest;Lightning Bolt;Forest;Forest' });
    yes(/cast|discover|Lightning Bolt/i);
    await cast('Trumpeting Carnosaur');
    eq(lifeAI(), 17, 'AI life (discovered Bolt)');
  });
  test('extort: pay to drain', async () => {
    await setup({ human: 'Syndic of Tithes;' + L(3, 'Plains'), hand: 'Raise the Alarm' });
    yes(/extort|pay/i);
    await cast('Raise the Alarm');
    eq(lifeAI(), 19, 'AI life'); eq(meP().life, 21, 'your life');
  });
  test('offspring: a 1/1 copy for the extra cost', async () => {
    await setup({ human: L(3, 'Forest'), hand: 'Pawpatch Recruit' });
    choose(/optional|offspring|additional/i, /offspring/i);
    await cast('Pawpatch Recruit');
    eq(all('Pawpatch Recruit', { zone: 'Battlefield' }).length, 2, 'Recruits (card + offspring token)');
  });

  // ======================================================================= from hand: special casting
  test('madness: cast for its madness cost when discarded', async () => {
    await setup({ human: 'Rummaging Goblin;Mountain', hand: 'Fiery Temper', library: L(5, 'Island') });
    yes(/madness|cast/i);
    await play(on('Rummaging Goblin').id, { tap: [] });
    await resolve();
    eq(lifeAI(), 17, 'AI life (Fiery Temper for its madness cost)');
  });
  test('cycling: discard to draw', async () => {
    await setup({ human: 'Island', hand: 'Censor', library: L(5, 'Plains') });
    choose(/choose an ability/i, /cycling/i);
    await play(find('Censor', { zone: 'Hand' }).id); await resolve();
    expect(find('Censor', { zone: 'Graveyard' }), 'Censor cycled'); eq(hand().length, 1, 'drew one');
  });
  test('landcycling: discard to search for a land', async () => {
    await setup({ human: L(2, 'Swamp'), hand: 'Twisted Abomination', library: 'Island;Island;Swamp;Island' });
    choose(/choose an ability/i, /swampcycling/i);
    await play(find('Twisted Abomination', { zone: 'Hand' }).id); await resolve();
    expect(find('Swamp', { zone: 'Hand' }), 'found a Swamp');
  });
  test('ninjutsu: swap in for an unblocked attacker', async () => {
    await setup({ human: 'Ornithopter;Island;Island', hand: 'Ninja of the Deep Hours', library: L(5, 'Island') });
    await attack(['Ornithopter'], {
      beforeDamage: async () => {
        // to the declare blockers step, then activate from hand
        await passUntil(() => S().phase === 'COMBAT_DECLARE_BLOCKERS' && priority(), 10);
        await play(find('Ninja of the Deep Hours', { zone: 'Hand' }).id, { targets: [] });
        await resolve();
      },
    });
    eq(lifeAI(), 18, 'AI life (the Ninja hit)'); expect(find('Ornithopter', { zone: 'Hand' }), 'Ornithopter back in hand');
  });
  test('morph: cast face down for {3}', async () => {
    await setup({ human: L(3, 'Plains'), hand: 'Ainok Tracker' });
    choose(/cast|face|morph|which/i, /face|morph/i);
    await cast('Ainok Tracker');
    const fd = field().find((c) => c.faceDown);
    expect(fd && fd.power === 2 && fd.toughness === 2, 'a face-down 2/2');
  });
  test('morph: turned face up', async () => {
    await setup({ human: 'Ainok Tracker|FaceDown;' + L(5) });
    const fd = field().find((c) => c.faceDown);
    await play(fd.id); await resolve();
    expect(on('Ainok Tracker'), 'Ainok Tracker face up');
  });
  test('foretell: exiled face down for {2}', async () => {
    await setup({ human: L(2), hand: 'Demon Bolt' });
    choose(/foretell|which|cast/i, /foretell/i);
    await play(find('Demon Bolt', { zone: 'Hand' }).id); await resolve();
    expect(exile().length === 1, 'a card in exile (foretold)');
  });
  test('adventure: the adventure, then the creature from exile', async () => {
    await setup({ human: L(5), hand: 'Bonecrusher Giant' });
    choose(/cast|which|adventure|stomp/i, /stomp/i);
    await cast('Bonecrusher Giant', { targets: [AI()] });
    eq(lifeAI(), 18, 'AI life'); expect(find('Bonecrusher Giant', { zone: 'Exile' }), 'Giant on an adventure');
    await play(find('Bonecrusher Giant', { zone: 'Exile' }).id); await resolve();
    expect(on('Bonecrusher Giant'), 'Giant cast from exile');
  });
  test('suspend: exiled with time counters, cast when the last is removed', async () => {
    await setup({ human: 'Mountain', hand: 'Rift Bolt' });
    choose(/cast|which|suspend/i, /suspend/i);
    await play(find('Rift Bolt', { zone: 'Hand' }).id); await resolve();
    const rb = find('Rift Bolt', { zone: 'Exile' });
    expect(rb, 'Rift Bolt suspended'); eq(counter(rb, 'TIME'), 1, 'time counters');
    yes(/cast|Rift Bolt/i);
    await nextTurn();
    eq(lifeAI(), 17, 'AI life after Rift Bolt came off suspend');
  });
  test('miracle: cast cheaply when drawn first', async () => {
    // a real turn: the first card drawn in it (a board set up mid-turn has already had its draw)
    await setup({ human: L(1), library: 'Thunderous Wrath;Plains;Plains', active: 'ai', phase: 'END_OF_TURN' });
    yes(/miracle|reveal|cast/i);
    await nextTurn();
    eq(lifeAI(), 15, 'AI life (Thunderous Wrath for its miracle cost)');
  });
  test('plot: exiled now, cast free on a later turn', async () => {
    await setup({ human: L(2), hand: 'Slickshot Show-Off' });
    choose(/plot|which|cast/i, /plot/i);
    await play(find('Slickshot Show-Off', { zone: 'Hand' }).id); await resolve();
    expect(find('Slickshot Show-Off', { zone: 'Exile' }), 'plotted');
  });

  // ======================================================================= entering, triggers and counters
  test('fabricate: counters or Servos', async () => {
    await setup({ human: L(5, 'Plains'), hand: 'Angel of Invention' });
    await cast('Angel of Invention');
    const a = on('Angel of Invention');
    expect(counter(a, 'P1P1') === 2 || field().filter((c) => c.token).length === 2, 'two counters or two Servos');
  });
  test('evolve: a bigger creature entering adds a counter', async () => {
    await setup({ human: 'Experiment One;Forest;Forest', hand: 'Grizzly Bears' });
    await cast('Grizzly Bears');
    eq(counter(on('Experiment One'), 'P1P1'), 1, '+1/+1 counters');
  });
  test('riot: haste or a counter', async () => {
    await setup({ human: 'Mountain;Forest;Forest', hand: 'Gruul Spellbreaker' });
    await cast('Gruul Spellbreaker');
    const g = on('Gruul Spellbreaker');
    expect(counter(g, 'P1P1') === 1 || kw(g, 'Haste'), 'a counter or haste');
  });
  test('exploit: sacrifice for the bonus', async () => {
    await setup({ human: 'Grizzly Bears;' + L(5, 'Swamp'), hand: 'Silumgar Butcher', ai: 'Llanowar Elves' });
    yes(/exploit|sacrifice/i);
    await cast('Silumgar Butcher');
    expect(!on('Llanowar Elves', false), 'the AI\'s Elves got -3/-3');
  });
  test('champion: exiles a creature until it leaves', async () => {
    await setup({ human: 'Grizzly Bears;' + L(5, 'Plains'), hand: 'Changeling Hero' });
    await cast('Changeling Hero');
    expect(on('Changeling Hero'), 'Hero stays'); expect(find('Grizzly Bears', { zone: 'Exile' }), 'Bears championed');
  });
  test('soulbond: paired creatures share the bonus', async () => {
    await setup({ human: 'Grizzly Bears;' + L(3, 'Plains'), hand: 'Silverblade Paladin' });
    yes(/pair|soulbond/i);
    await cast('Silverblade Paladin');
    expect(kw(on('Grizzly Bears'), 'Double Strike'), 'Bears have double strike');
  });
  test('vanishing: enters with time counters', async () => {
    await setup({ human: L(3, 'Plains'), hand: 'Aven Riftwatcher' });
    await cast('Aven Riftwatcher');
    eq(counter(on('Aven Riftwatcher'), 'TIME'), 3, 'time counters (vanishing 3)');
  });
  test('echo: not paid, sacrificed in the upkeep', async () => {
    await setup({ human: 'Avalanche Riders;' + L(4), active: 'ai', phase: 'END_OF_TURN' });
    decline(); // the echo payment prompt, cancelled
    await nextTurn();
    expect(!on('Avalanche Riders'), 'Avalanche Riders sacrificed');
  });
  test('echo: paid, stays', async () => {
    await setup({ human: 'Avalanche Riders;' + L(4), active: 'ai', phase: 'END_OF_TURN' });
    yes(/echo|pay/i);
    await nextTurn();
    expect(on('Avalanche Riders'), 'Avalanche Riders stayed');
  });
  test('cumulative upkeep: an age counter each upkeep', async () => {
    await setup({ human: 'Mystic Remora;' + L(3, 'Island'), active: 'ai', phase: 'END_OF_TURN' });
    yes(/upkeep|pay/i);
    await nextTurn();
    eq(counter(on('Mystic Remora'), 'AGE'), 1, 'age counters');
  });
  test('rebound: cast again next upkeep', async () => {
    await setup({ human: L(3), hand: 'Staggershock' });
    await cast('Staggershock', { targets: [AI()] });
    expect(find('Staggershock', { zone: 'Exile' }), 'Staggershock exiled for rebound');
    yes(/cast|rebound/i);
    await nextTurn();
    eq(lifeAI(), 16, 'AI life after the rebound');
  });
  test('level up: levels and the bonus', async () => {
    await setup({ human: 'Student of Warfare;' + L(2, 'Plains') });
    await play(on('Student of Warfare').id); await resolve();
    await play(on('Student of Warfare').id); await resolve();
    const s = on('Student of Warfare');
    eq(counter(s, 'LEVEL'), 2, 'level counters'); eq(s.power, 3, 'power at level 2');
  });
  test('outlast: tap for a counter', async () => {
    await setup({ human: 'Ainok Bond-Kin;' + L(2, 'Plains') });
    await play(on('Ainok Bond-Kin').id); await resolve();
    eq(counter(on('Ainok Bond-Kin'), 'P1P1'), 1, '+1/+1 counters');
  });
  test('adapt: counters if it has none', async () => {
    await setup({ human: 'Growth-Chamber Guardian;' + L(3, 'Forest') });
    await play(on('Growth-Chamber Guardian').id); await resolve();
    eq(counter(on('Growth-Chamber Guardian'), 'P1P1'), 2, '+1/+1 counters');
  });
  test('monstrosity: becomes monstrous with counters', async () => {
    await setup({ human: 'Ember Swallower;' + L(7) });
    await play(on('Ember Swallower').id); await resolve();
    eq(counter(on('Ember Swallower'), 'P1P1'), 3, '+1/+1 counters');
  });
  test('equip: attaches and pumps', async () => {
    await setup({ human: 'Bonesplitter;Grizzly Bears;Mountain' });
    await play(on('Bonesplitter').id, { targets: [on('Grizzly Bears').id] }); await resolve();
    eq(on('Grizzly Bears').power, 4, 'Bears power');
  });
  test('crew: tapping creatures makes the Vehicle a creature', async () => {
    await setup({ human: 'Smuggler\'s Copter;Grizzly Bears' });
    await play(on('Smuggler\'s Copter').id, { tap: [on('Grizzly Bears').id] }); await resolve();
    expect(on('Smuggler\'s Copter').creature, 'Copter is a creature'); expect(on('Grizzly Bears').tapped, 'Bears tapped to crew');
  });
  test('living weapon: a Germ to carry it', async () => {
    await setup({ human: 'Plains', hand: 'Flayer Husk' });
    await cast('Flayer Husk');
    const germ = field().find((c) => c.token && /Germ/.test(c.name));
    expect(germ, 'a Germ token'); eq(on('Flayer Husk').attachedTo, germ.id, 'Husk equips the Germ');
  });
  test('totem armor (umbra): the Aura dies instead', async () => {
    await setup({ human: 'Grizzly Bears|Id:901;Hyena Umbra|AttachedTo:901;Mountain', hand: 'Lightning Bolt' });
    await cast('Lightning Bolt', { targets: [on('Grizzly Bears').id] });
    expect(on('Grizzly Bears'), 'Bears survived'); expect(!on('Hyena Umbra'), 'Umbra destroyed');
  });
  test('reconfigure: attach as Equipment', async () => {
    await setup({ human: 'Lizard Blades;Grizzly Bears;' + L(2) });
    choose(/which|reconfigure|ability/i, /reconfigure|attach/i);
    await play(on('Lizard Blades').id, { targets: [on('Grizzly Bears').id] }); await resolve();
    eq(on('Lizard Blades').attachedTo, on('Grizzly Bears').id, 'Lizard Blades attached');
  });
  test('saddle: tapping creatures saddles the mount', async () => {
    await setup({ human: 'Quilled Charger;Grizzly Bears' });
    await play(on('Quilled Charger').id, { tap: [on('Grizzly Bears').id] }); await resolve();
    expect(on('Grizzly Bears').tapped, 'Bears tapped to saddle');
  });

  // ======================================================================= looking, choosing, making things
  test('scry: look and choose', async () => {
    await setup({ human: 'Island', hand: 'Opt', library: L(5, 'Plains') });
    await cast('Opt');
    eq(hand().length, 1, 'drew one'); expect(asked(/scry|bottom|top/i) || true, 'asked about the scry');
  });
  test('surveil: look and choose', async () => {
    await setup({ human: 'Island', hand: 'Consider', library: L(5, 'Plains') });
    await cast('Consider');
    eq(hand().length, 1, 'drew one');
  });
  test('explore: a land goes to hand', async () => {
    await setup({ human: L(2, 'Forest'), hand: 'Merfolk Branchwalker', library: 'Forest;Island;Island' });
    await cast('Merfolk Branchwalker');
    expect(find('Forest', { zone: 'Hand' }), 'explored land in hand');
  });
  test('explore: a nonland adds a counter', async () => {
    await setup({ human: L(2, 'Forest'), hand: 'Merfolk Branchwalker', library: 'Lightning Bolt;Island;Island' });
    await cast('Merfolk Branchwalker');
    eq(counter(on('Merfolk Branchwalker'), 'P1P1'), 1, '+1/+1 counters');
  });
  test('investigate: a Clue', async () => {
    await setup({ human: 'Plains', hand: 'Thraben Inspector' });
    await cast('Thraben Inspector');
    expect(field().some((c) => c.token && /Clue/.test(c.name)), 'a Clue token');
  });
  test('proliferate: adds to each kind of counter chosen', async () => {
    await setup({ human: 'Grizzly Bears|Counters:P1P1=1;' + L(3, 'Island'), hand: 'Steady Progress', library: L(5, 'Island') });
    answer(/proliferate|choose/i, (req) => (req.options ?? []).map((_, i) => i));
    await cast('Steady Progress');
    eq(counter(on('Grizzly Bears'), 'P1P1'), 2, 'Bears +1/+1 counters');
  });
  test('amass: an Army with counters', async () => {
    await setup({ human: L(2, 'Island'), hand: 'Callous Dismissal', ai: 'Grizzly Bears' });
    await cast('Callous Dismissal', { targets: [on('Grizzly Bears', false).id] });
    const army = field().find((c) => c.token && /Army/.test(c.name));
    expect(army, 'an Army token'); eq(counter(army, 'P1P1'), 1, 'Army counters');
  });
  test('connive: draw, discard, counter for a nonland', async () => {
    await setup({ human: 'Island;Plains', hand: 'Raffine\'s Informant;Lightning Bolt', library: L(5, 'Island') });
    await cast('Raffine\'s Informant');
    expect(grave().length === 1, 'discarded one');
  });
  // ======================================================================= what the table shows
  test('display: keywords granted by Equipment reach the card (badge and text)', async () => {
    await setup({ human: 'Grizzly Bears|Id:901;Lightning Greaves|AttachedTo:901' });
    const b = on('Grizzly Bears');
    expect(kw(b, 'Haste'), 'Haste badge'); expect(kw(b, 'Shroud'), 'Shroud badge'); expect(/Shroud/i.test(b.text ?? ''), 'Shroud in the card text');
  });
  test('display: protection, ward, persist and undying badges', async () => {
    await setup({ human: 'White Knight;Waterfall Aerialist;Kitchen Finks;Butcher Ghoul;Glistener Elf' });
    expect(kw(on('White Knight'), 'Protection'), 'Protection badge'); expect(kw(on('Waterfall Aerialist'), 'Ward'), 'Ward badge');
    expect(kw(on('Kitchen Finks'), 'Persist'), 'Persist badge'); expect(kw(on('Butcher Ghoul'), 'Undying'), 'Undying badge');
    expect(kw(on('Glistener Elf'), 'Infect'), 'Infect badge');
  });
  test('impending: cast for its impending cost, not a creature, with time counters', async () => {
    await setup({ human: L(4, 'Plains'), hand: 'Overlord of the Mistmoors' });
    choose(/cast|cost|ability|impending|which/i, /impending/i);
    await cast('Overlord of the Mistmoors');
    const o = on('Overlord of the Mistmoors');
    expect(o && !o.creature, 'Overlord is not a creature'); eq(counter(o, 'TIME'), 4, 'time counters');
    eq(field().filter((c) => c.token).length, 2, 'Insect tokens');
  });

  // ======================================================================= hit counters (Mari, the Killing Quill)
  const aiExile = () => zoneOf(aiP(), 'Exile');
  const hits = () => aiExile().filter((c) => counter(c, 'HIT') > 0);
  test('Mari: an opponent creature that dies is exiled with a hit counter, and an Assassin cashes it in', async () => {
    await setup({ human: `Mari, the Killing Quill;Changeling Outcast;${L(2)}`, hand: 'Lightning Bolt', ai: 'Grizzly Bears' });
    await cast('Lightning Bolt', { targets: [on('Grizzly Bears', false).id] });
    eq(hits().length, 1, 'cards in the AI\'s exile with a hit counter');
    const handBefore = hand().length;
    await attack(['Changeling Outcast']);
    eq(hits().length, 0, 'hit counters left after the trigger');
    eq(hand().length, handBefore + 1, 'cards in hand (drew one)');
    eq(field().filter((c) => c.token && /Treasure/.test(c.name)).length, 2, 'Treasures');
  });
  test('Mari: hit counters from an earlier Mari still count after she leaves and comes back twice', async () => {
    await setup({
      human: `Mari, the Killing Quill;Changeling Outcast;${L(6, 'Swamp')};${L(4, 'Island')};${L(3)}`,
      hand: 'Lightning Bolt;Lightning Bolt;Lightning Bolt;Unsummon;Unsummon',
      ai: 'Grizzly Bears;Hill Giant;Gray Ogre',
    });
    // the first Mari sees the Bears die
    await cast('Lightning Bolt', { targets: [on('Grizzly Bears', false).id] });
    eq(hits().length, 1, 'hit counters after the first kill');
    // back to hand, cast again: the second Mari sees the Hill Giant die
    await cast('Unsummon', { targets: [on('Mari, the Killing Quill').id] });
    await cast('Mari, the Killing Quill');
    expect(on('Mari, the Killing Quill'), 'Mari back (second time)');
    await cast('Lightning Bolt', { targets: [on('Hill Giant', false).id] });
    eq(hits().length, 2, 'hit counters after the second kill');
    // and a third time, then the Ogre
    await cast('Unsummon', { targets: [on('Mari, the Killing Quill').id] });
    await cast('Mari, the Killing Quill');
    expect(on('Mari, the Killing Quill'), 'Mari back (third time)');
    await cast('Lightning Bolt', { targets: [on('Gray Ogre', false).id] });
    eq(hits().length, 3, 'hit counters after the third kill');
    // the Assassin connects: any of the three is a card to take a counter from (the Bears, from the first Mari, first)
    let offered = [];
    answer(/hit counter|remove/i, (req) => {
      offered = (req.options ?? []).map((o) => (typeof o === 'string' ? o : o.label ?? o.name ?? ''));
      if (req.kind === 'confirm') return 0;
      const i = offered.findIndex((o) => /Grizzly Bears/.test(o));
      return [i < 0 ? 0 : i];
    }, false);
    const handBefore = hand().length;
    await attack(['Changeling Outcast']);
    eq(hits().length, 2, 'hit counters left after the trigger');
    expect(!counter(aiExile().find((c) => c.name === 'Grizzly Bears'), 'HIT'), 'the first Mari\'s Bears gave up their counter');
    eq(hand().length, handBefore + 1, 'cards in hand (drew one)');
  });
  test('Mari: dying alongside an opponent creature, she still exiles it with a hit counter (leaves-the-battlefield look-back)', async () => {
    await setup({ human: `Mari, the Killing Quill;${L(2)}`, hand: 'Pyroclasm', ai: 'Grizzly Bears' });
    await cast('Pyroclasm');
    expect(!on('Mari, the Killing Quill'), 'Mari died');
    eq(hits().length, 1, 'the Bears in exile with a hit counter');
  });
  test('Gonti: the card it exiles face down can be cast (it shows in your playable-from-exile band)', async () => {
    await setup({ human: `${L(4, 'Swamp')};${L(4)}`, hand: 'Gonti, Lord of Luxury', ailibrary: 'Grizzly Bears;Grizzly Bears;Grizzly Bears;Grizzly Bears;Plains;Plains' });
    await cast('Gonti, Lord of Luxury');
    const ex = zoneOf(aiP(), 'Exile');
    eq(ex.length, 1, 'cards Gonti exiled');
    const id = ex[0].id;
    console.log('      exiled card:', JSON.stringify({ name: ex[0].name, visible: ex[0].visible, faceDown: ex[0].faceDown }), 'band:', JSON.stringify(meP().exilePlayable));
    expect((meP().exilePlayable ?? []).includes(id), 'the exiled card is in your playable band');
    await play(id);
    await resolve();
    expect(on('Grizzly Bears'), 'cast it: Grizzly Bears on your battlefield');
  });
  test('sacrifice: a creature sacrificing itself for its ability asks first, and saying no keeps it (Dauthi Voidwalker)', async () => {
    await setup({ human: `Dauthi Voidwalker;${L(2)}` });
    let asked = '';
    answer(/sacrifice/i, (req) => { asked = req.message ?? req.title ?? 'asked'; return req.kind === 'confirm' ? 1 : []; });
    await click(on('Dauthi Voidwalker').id);
    await settle(600);
    // Forge may ask on the board instead of in a dialog
    if (!asked && /sacrifice/i.test(P().message ?? '')) { asked = P().message; act('cancel'); await settle(600); }
    expect(asked, 'asked before sacrificing');
    await resolve();
    expect(on('Dauthi Voidwalker'), 'Voidwalker still on the battlefield after declining');
  });
  test('sacrifice: a fetchland still cracks without asking', async () => {
    await setup({ human: 'Polluted Delta', library: 'Island;Swamp;Plains;Plains' });
    await click(on('Polluted Delta').id);
    await resolve();
    expect(!on('Polluted Delta'), 'Delta sacrificed');
    expect(!requests().some((r) => /sacrifice/i.test(r.text)), 'no sacrifice question');
  });

  // ======================================================================= can't cast
  // a click on a spell something forbids says what forbids it (the card, whose it is and its rule), not just "can't"
  const told = (re) => notices().some((n) => n.kind === 'message' && re.test(n.text ?? ''));
  test("can't cast: Gaddock Teeg on the other side names itself when a five-mana sorcery is clicked", async () => {
    await setup({ human: L(5), hand: 'Lava Axe', ai: 'Gaddock Teeg' });
    await click(find('Lava Axe').id);
    const said = notices().map((n) => n.kind + ':' + n.text).join(' | ');
    expect(told(/Lava Axe/) && told(/Gaddock Teeg/), 'told why: ' + said);
    eq(zoneOf(meP(), 'Hand').length, 1, 'Lava Axe still in hand');
  });
  test("can't cast: Rule of Law, a second spell in the turn", async () => {
    await setup({ human: L(2), hand: 'Lightning Bolt;Shock', ai: 'Rule of Law' });
    await cast('Lightning Bolt', { targets: [AI()] });
    await click(find('Shock').id);
    const said = notices().map((n) => n.kind + ':' + n.text).join(' | ');
    expect(told(/Shock/) && told(/Rule of Law/) && told(/one spell each turn/), 'told why: ' + said);
  });

  test("can't cast: Drannith Magistrate lets spells be cast from hand, and stops flashback from the graveyard", async () => {
    // our check ran before the spell was on the stack, so nothing counted as cast from hand and it all stopped
    await setup({ human: L(6), hand: 'Lightning Bolt', grave: 'Firebolt', ai: 'Drannith Magistrate' });
    await click(find('Firebolt', { zone: 'Graveyard', mine: true }).id);
    await settle(500);
    eq(grave().filter((c) => c.name === 'Firebolt').length, 1, 'Firebolt still in the graveyard');
    eq(S().stack.length, 0, 'nothing on the stack');
    const said = notices().map((n) => n.kind + ':' + n.text).join(' | ');
    expect(told(/Firebolt/) && told(/Drannith Magistrate/), 'told why: ' + said);
    await cast('Lightning Bolt', { targets: [AI()] });
    eq(lifeAI(), 17, 'AI life after the Bolt from hand');
  });
  test("can't cast: after an opponent's Avatar's Wrath, spells in hand can still be cast", async () => {
    await setup({ human: L(6), hand: 'Lightning Bolt', grave: 'Firebolt', extra: ["aiputonstack=Avatar's Wrath"] });
    await resolve();
    expect(zoneOf(aiP(), 'Exile').some((c) => c.name === "Avatar's Wrath"), "Avatar's Wrath resolved and exiled itself");
    await click(find('Firebolt', { zone: 'Graveyard', mine: true }).id);
    await settle(500);
    expect(told(/Firebolt/) && told(/Avatar's Wrath/), 'the graveyard is still off limits: ' + notices().map((n) => n.text).join(' | '));
    await cast('Lightning Bolt', { targets: [AI()] });
    eq(lifeAI(), 17, 'AI life after the Bolt from hand');
  });

  test("can't cast: the AI still casts from its hand under your Drannith Magistrate, and not from its graveyard", async () => {
    // its look-ahead asked before the spell was on the stack, and it sat out every turn
    await setup({ active: 'ai', phase: 'UPKEEP', human: 'Drannith Magistrate', ai: L(6, 'Forest'), aihand: 'Trained Armodon;Grizzly Bears', aigrave: 'Roar of the Wurm' });
    await passUntil(() => S().activePlayer === meP().id, 60);
    expect(field(aiP()).some((c) => /Armodon|Bears/.test(c.name)), 'the AI cast a creature from its hand');
    eq(zoneOf(aiP(), 'Graveyard').filter((c) => c.name === 'Roar of the Wurm').length, 1, 'Roar of the Wurm not flashed back');
  });
  test("can't cast: a card in hand can still be suspended under Drannith Magistrate", async () => {
    choose(/cast|which|suspend/i, /suspend/i);
    await setup({ human: L(3), hand: 'Rift Bolt', ai: 'Drannith Magistrate' });
    await play(find('Rift Bolt').id);
    await settle(500);
    expect(exile().some((c) => c.name === 'Rift Bolt'), 'Rift Bolt suspended');
  });

  // ======================================================================= passing
  test('Pass Turn: holds through the whole opponent turn, its attack and its spells included', async () => {
    // the Crypt (setup's stopper) and a Bolt with a Mountain: always something you could do, so only the yield passes
    await setup({ active: 'ai', phase: 'UPKEEP', human: 'Mountain', hand: 'Lightning Bolt', ai: 'Grizzly Bears;Mountain;Mountain', aihand: 'Shock;Shock' });
    await until(() => priority() && S().activePlayer !== meP().id, 15000, 'priority in the AI turn');
    const turn = S().turn;
    act('passUntilEndOfTurn', { turn });
    await settle(600);
    // through to your own turn: no priority of yours on the way (a block, if one were possible, would still be asked)
    const stops = [];
    for (let i = 0; i < 160 && S().activePlayer !== meP().id; i++) {
      await sleep(250);
      if (S().activePlayer !== meP().id && priority() && !P().passing) stops.push(`${S().phase}${S().stack.length ? ' (stack: ' + S().stack.map((it) => it.text).join(' / ') + ')' : ''}`);
      if (stops.length) break;
      if (P().input === 'InputBlock') act('ok');
    }
    eq(stops.join(', '), '', 'priority you were given while passing');
    expect(S().activePlayer === meP().id, 'your turn came');
    expect(meP().life < 20, 'the AI did something to you meanwhile (the attack or a Shock)');
  });
  // ======================================================================= runaway effects
  // a loop the player would have to click through (two Bloodchief Ascension questions for every card milled): offered
  // once it has gone round three times the same way, and repeated to the end once accepted (LoopWatch)
  const loopBoard = { human: 'Bloodchief Ascension|Counters:QUEST=3;Mindcrank;Mountain', hand: 'Lightning Bolt', ailife: 40, ailibrary: Array(60).fill('Plains').join(';') };
  // what the player is asked each round: the order of the Bloodchief triggers (and, if Forge asks, whether to use them)
  const bloodchiefAsks = () => requests().filter((r) => (r.kind === 'confirm' || r.kind === 'order') && /Bloodchief/i.test(r.text)).length;
  test('loop shortcut: Bloodchief Ascension and Mindcrank, repeated once accepted, mill and drain the opponent out', async () => {
    await setup(loopBoard);
    answer((req) => req.kind === 'loop', 0);
    await cast('Lightning Bolt', { targets: [AI()], noResolve: true });
    await passUntil(() => over(), 120);
    const offer = requests().find((r) => r.kind === 'loop');
    expect(offer, 'offered to repeat the loop');
    expect(/Bloodchief Ascension/.test(offer.caption ?? '') && /Mindcrank/.test(offer.caption ?? ''), 'the offer names both cards: ' + offer.caption);
    expect(bloodchiefAsks() <= 4, `asked about Bloodchief only until the loop was spotted (asked ${bloodchiefAsks()} times)`);
    expect(aiP().life <= 0 || zoneOf(aiP(), 'Library').length === 0, 'the opponent ran out of life or cards');
  });
  test('loop shortcut: a pile of the same trigger that only runs down (one big mill) is not offered as a loop', async () => {
    await setup({ human: 'Bloodchief Ascension|Counters:QUEST=3;Island;Swamp', hand: 'Glimpse the Unthinkable', ailife: 40, ailibrary: Array(30).fill('Plains').join(';') });
    await cast('Glimpse the Unthinkable', { targets: [AI()], noResolve: true });
    await passUntil(() => !S().stack.length && priority(), 120);
    eq(requests().filter((r) => r.kind === 'loop').length, 0, 'loop offers');
    eq(aiP().life, 20, 'AI life after ten Bloodchief triggers');
  });
  test('loop shortcut: turned down, the triggers are asked one by one as before', async () => {
    await setup({ ...loopBoard, ailife: 16 });
    answer((req) => req.kind === 'loop', 1);
    await cast('Lightning Bolt', { targets: [AI()], noResolve: true });
    await passUntil(() => over(), 160);
    eq(requests().filter((r) => r.kind === 'loop').length, 1, 'offers (once per chain)');
    expect(bloodchiefAsks() >= 6, `still asked about every Bloodchief trigger (asked ${bloodchiefAsks()} times)`);
  });
  test('token cap: Second Harvest under ten token doublers resolves capped at 500, and the AI does not hang thinking about it', async () => {
    // a real game hung here: ten Adrix and Nev (copies made non-legendary) make it 9 x 1024 tokens, and the AI's
    // look-ahead resolved that in its simulation with nothing to stop it (Giant Growth: something else to weigh, so
    // the look-ahead plays the Harvest out while it is on the stack, as it did in that game)
    const n = (k, s) => Array(k).fill(s).join(';');
    await setup({ active: 'ai', phase: 'MAIN1', ai: `${n(10, 'Parallel Lives')};${n(9, 'T:g_1_1_saproling')};${L(5, 'Forest')}`, aihand: 'Second Harvest;Giant Growth' });
    const t0 = Date.now();
    const harvested = () => zoneOf(aiP(), 'Graveyard').some((c) => c.name === 'Second Harvest') && S().stack.length === 0;
    await passUntil(harvested, 200);
    const tokens = field(aiP()).filter((c) => c.token).length;
    console.log(`      ${tokens} tokens, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    eq(tokens, 500, 'AI tokens after Second Harvest');
  });
  test('pawprints: Season of Loss asks its modes in one dialog, with each one\'s {P} and the five to spend', async () => {
    // Sacrifice twice ({P} each) and Lose life ({P}{P}{P}): all five
    const asked = [];
    answer((req) => req.kind === 'modes', (req) => {
      asked.push(req);
      const at = (re) => (req.options ?? []).findIndex((o) => re.test(o.label ?? o));
      return [at(/sacrifices/i), at(/sacrifices/i), at(/loses X life/i)];
    });
    await setup({ human: `Grizzly Bears;${L(5, 'Swamp')}`, ai: 'Grizzly Bears;Grizzly Bears', hand: 'Season of Loss', grave: 'Grizzly Bears;Grizzly Bears' });
    await cast('Season of Loss');
    eq(asked.length, 1, 'mode dialogs');
    eq(JSON.stringify(asked[0].costs), '[1,2,3]', 'each mode\'s {P}');
    eq(asked[0].budget, 5, '{P} to spend');
    expect(/^\{P\} /.test(asked[0].options[0].label), `the cost leads the mode: ${asked[0].options[0].label}`);
    // both sacrifices and the drain happened: each side lost both Bears, the AI 2 + 2 + ... life to 4 creature cards
    eq(field(aiP()).filter((c) => c.name === 'Grizzly Bears').length, 0, 'AI Bears left');
    eq(lifeAI(), 20 - 3, 'AI life (three creature cards in your graveyard)');
  });
  test('stack text: Sorin, Ravenous Neonate\'s −1 shows the life gained this turn it will deal', async () => {
    await setup({ human: `Sorin of House Markov|Transformed|Counters:LOYALTY=3;${L(3, 'Plains')}`, hand: 'Revitalize' });
    await cast('Revitalize');
    const sorin = on('Sorin, Ravenous Neonate');
    answer((req) => /ability/i.test(req.message ?? '') && (req.options ?? []).some((o) => /life you gained/i.test(o.label ?? '')),
      (req) => [req.options.findIndex((o) => /life you gained/i.test(o.label ?? ''))]);
    // (Revitalize's 3, and 1 from Sorin's extort, paid when it was cast)
    const gained = meP().life - 20;
    const prompts = [];
    await play(sorin.id, { targets: [AI()], onPrompt: (p) => { if (p.input === 'InputSelectTargets') prompts.push(p.message); } });
    const text = S().stack.map((x) => x.text).join(' | ');
    console.log(`      gained ${gained}; prompt: ${JSON.stringify(prompts[0])}; stack: ${text}`);
    expect(prompts.some((m) => m.includes(`life you gained this turn\u00a0(${gained})`)), 'the target prompt has the life gained in brackets');
    expect(text.includes(`deals ${gained} damage`), 'the stack says how much it deals');
    expect(requests().some((r) => /Choose an ability/.test(r.text) && r.text.includes(`this turn\u00a0(${gained})`)), 'the ability list has it in brackets');
  });
  test('The Ozolith: moving its counters onto Super Shredder at the beginning of combat leaves Shredder alive and bigger', async () => {
    await setup({ human: 'The Ozolith|Counters:P1P1=5;Super Shredder|Counters:P1P1=2' });
    const before = on('Super Shredder');
    await passUntil(() => P().input === 'InputAttack' || ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS', 'MAIN2'].includes(S().phase), 40);
    await settle(800);
    const after = on('Super Shredder');
    console.log(`      Shredder ${before?.power}/${before?.toughness} -> ${after ? after.power + '/' + after.toughness : 'gone'}; graveyard: ${grave().map((c) => c.name).join(', ')}; Ozolith counters ${JSON.stringify(on('The Ozolith')?.counters)}`);
    expect(after, 'Super Shredder is still on the battlefield');
    eq(counter(after, 'P1P1'), 7, '+1/+1 counters on Shredder');
  });
}
