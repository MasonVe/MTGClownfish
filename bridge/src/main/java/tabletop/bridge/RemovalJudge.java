package tabletop.bridge;

import forge.ai.AiThreat;
import forge.game.Game;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.event.GameEvent;
import forge.game.event.GameEventCardDamaged;
import forge.game.event.GameEventPlayerDamaged;
import forge.game.player.Player;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * How the AIs spend their removal and counterspells: on the threats a table would gang up on, not on whatever
 * came down first. A card's threat is the larger of
 * <ul>
 *   <li>its EDHREC salt score (salt.tsv, roughly 0 to 3.5: how much Commander players hate facing it), and</li>
 *   <li>the damage it has dealt to the table this game (players and planeswalkers other than its controller's),
 *       scaled so an eighth of a player's starting life (5 in Commander) counts as much as a salt score of 1.</li>
 * </ul>
 * A card the salt list has no clear word on (not listed, or never voted on) goes by its damage alone, and one that
 * has dealt none either is left to Forge's own judgement. With the threat known:
 * <ul>
 *   <li>removal targets the biggest threat first (on top of Forge's own ranking by stats and board position);</li>
 *   <li>a single-target removal spell fires straight away on a big threat, and is held for later on a small one,
 *       less strictly the more removal the AI has in hand. Forge's tactical moments (killing a blocker for a
 *       bigger attack, saving an attacker, answering a pump spell) still fire it, as does the AI being low on life
 *       or about to discard;</li>
 *   <li>a counterspell is spent on what's worth it: salt, the body a creature brings, or sheer mana value, judged against
 *       a bar that drops with more counterspells in hand, low life or a full grip. Everything else resolves, unless it's
 *       aimed at the AI or its permanents (Forge's own judgement). The look-ahead can't overrule a "let it resolve"
 *       (engine patch 0013).</li>
 * </ul>
 */
final class RemovalJudge implements AiThreat.Judge {
    /** at or above this, a threat is answered as soon as Forge has a moment for it */
    static final double FIRE = 1.8;
    /** below this (with one removal spell in hand), the removal waits for something bigger */
    static final double HOLD = 0.6;
    /** a spell worth this much is countered, with one counterspell in hand (less strictly with more) */
    static final double COUNTER = 1.0;
    /** how far who is casting moves a close call */
    static final double CASTER = 0.15;
    /** removal priority per point of threat (a creature's evaluation is about 100 to 400) */
    static final int PRIORITY_PER_THREAT = 80;
    /** salt scores under this are cards hardly anyone voted on: no clear word */
    static final double SALT_UNCLEAR = 0.05;

    private static final Set<ApiType> REMOVAL = EnumSet.of(ApiType.Destroy, ApiType.ChangeZone, ApiType.DealDamage,
            ApiType.Sacrifice, ApiType.Counter);

    private static final Map<String, Double> SALT = loadSalt();
    /** card id → damage it has dealt to the table this game */
    private static final Map<Integer, Integer> DEALT = new ConcurrentHashMap<>();
    private static volatile Game dealtIn;
    /** the last decision logged for each (removal, target), so the log says when it changes, not on every look */
    private static final Map<String, Boolean> LOGGED = new ConcurrentHashMap<>();

    private RemovalJudge() { }

    /** Puts the judge in charge of the AIs' removal and counterspells. */
    static void install() {
        AiThreat.set(new RemovalJudge());
        System.out.println("[removal] salt scores for " + SALT.size() + " cards");
    }

    private static Map<String, Double> loadSalt() {
        final Map<String, Double> m = new HashMap<>();
        try (InputStream in = RemovalJudge.class.getResourceAsStream("/salt.tsv")) {
            if (in == null) return m;
            final BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            for (String line; (line = r.readLine()) != null; ) {
                final int tab = line.lastIndexOf('\t');
                if (tab <= 0) continue;
                try {
                    m.put(line.substring(0, tab), Double.parseDouble(line.substring(tab + 1)));
                } catch (final NumberFormatException ignored) { }
            }
        } catch (final java.io.IOException e) {
            System.err.println("[removal] salt scores unreadable: " + e);
        }
        return m;
    }

    private static String key(final String name) {
        return name.split("\\s+//?\\s+")[0].strip().toLowerCase(Locale.ROOT);
    }

    // ---- damage dealt to the table ----------------------------------------------------------------

    /** Every event of the game being played (not the AI's look-ahead copies). */
    static void onEvent(final Game game, final GameEvent event) {
        if (game != dealtIn) {
            DEALT.clear();
            LOGGED.clear();
            dealtIn = game;
        }
        if (event instanceof GameEventPlayerDamaged e && e.source() != null && e.amount() > 0) {
            if (!same(e.target(), e.source().getController())) DEALT.merge(e.source().getId(), e.amount(), Integer::sum);
        } else if (event instanceof GameEventCardDamaged e && e.source() != null && e.card() != null && e.amount() > 0
                && e.card().getCurrentState() != null && e.card().getCurrentState().isPlaneswalker()) {
            if (!same(e.card().getController(), e.source().getController())) DEALT.merge(e.source().getId(), e.amount(), Integer::sum);
        }
    }

    private static boolean same(final PlayerView a, final PlayerView b) {
        return a != null && b != null && a.getId() == b.getId();
    }

    // ---- threat -----------------------------------------------------------------------------------

    /** The card's salt score, or NaN when the list has no clear word on it (tokens never do). */
    static double salt(final Card c) {
        if (c == null || c.isToken()) return Double.NaN;
        Double s = SALT.get(key(c.getName()));
        if (s == null && c.getPaperCard() != null) s = SALT.get(key(c.getPaperCard().getName()));
        return s == null || s < SALT_UNCLEAR ? Double.NaN : s;
    }

    /** The damage the card has dealt to the table, as threat: an eighth of a starting life total is 1. */
    static double damage(final Card c, final Player ai) {
        final int dealt = c == null ? 0 : DEALT.getOrDefault(c.getId(), 0);
        if (dealt == 0) return 0;
        return dealt / Math.max(2.5, ai.getStartingLife() / 8.0);
    }

    /** The card's threat, or NaN when neither its salt nor its damage says anything. */
    static double threat(final Card c, final Player ai) {
        final double salt = salt(c);
        final double dmg = damage(c, ai);
        if (Double.isNaN(salt)) return dmg > 0 ? dmg : Double.NaN;
        return Math.max(salt, dmg);
    }

    // ---- the judge --------------------------------------------------------------------------------

    @Override
    public int removalPriority(final Player ai, final Card c) {
        if (c == null || !c.getController().isOpponentOf(ai) || !AiSkill.of(ai).weighsThreats()) return 0;
        final double t = threat(c, ai);
        return Double.isNaN(t) ? 0 : (int) Math.round(t * PRIORITY_PER_THREAT);
    }

    @Override
    public Boolean useRemovalNow(final SpellAbility sa, final Card c) {
        final Player ai = sa.getActivatingPlayer();
        if (ai == null || c == null || !c.getController().isOpponentOf(ai) || !AiSkill.of(ai).weighsThreats()) return null;
        final double t = threat(c, ai);
        if (Double.isNaN(t)) return null;
        if (t >= FIRE) return decided(sa, c, true, t, "a big threat");
        if (pressed(ai)) return null;
        final int removal = removalInHand(ai);
        final double bar = HOLD * (removal >= 3 ? 0.5 : removal == 2 ? 0.75 : 1.0);
        if (t < bar) return decided(sa, c, false, t, "holding it for something bigger");
        return null;
    }

    @Override
    public Boolean counterNow(final SpellAbility sa, final SpellAbility target) {
        final Player ai = sa.getActivatingPlayer();
        final Card c = target.getHostCard();
        if (ai == null || c == null || !target.isSpell() || !sa.isSpell() || !target.getActivatingPlayer().isOpponentOf(ai)
                || !AiSkill.of(ai).weighsThreats()) return null;
        // a counterspell on the stack: over the AI's own spell it's Forge's to answer, over anybody else's it's their fight
        if (target.getApi() == ApiType.Counter) return countersSpellOf(target, ai) ? null : decided(sa, c, false, 0, "not our fight");
        final double t = worthCountering(target, c, ai);
        if (t >= FIRE) return decided(sa, c, true, t, "a big threat");
        // a spell aimed at the AI or its things is Forge's to judge (it counters removal and burn aimed its way)
        if (aimedAt(target, ai)) return null;
        // otherwise the judge decides, one way or the other: left to Forge, anything of mana value 3 or more is countered
        final int counters = removalInHand(ai);
        final double bar = COUNTER * (pressed(ai) ? 0.6 : counters >= 3 ? 0.65 : counters == 2 ? 0.8 : 1.0);
        double worth = t;
        // close calls go by who is casting: the player ahead is stopped sooner than one who is no danger
        if (Math.abs(t - bar) <= CASTER && ai.getOpponents().size() > 1) {
            worth += target.getActivatingPlayer() == forge.ai.AiOpponents.mostThreatening(ai, ai.getOpponents()) ? CASTER : -CASTER;
        }
        return worth >= bar ? decided(sa, c, true, t, "worth a counterspell") : decided(sa, c, false, t, "letting it resolve");
    }

    /**
     * How much a spell is worth countering, on the threat scale: its salt, the body it brings (a 6/6 trampler is about
     * 1.5, a 2/2 nothing), or its mana value (six mana is about 1), whichever is most; a commander a little more, since it
     * costs two more the next time.
     */
    private static double worthCountering(final SpellAbility target, final Card c, final Player ai) {
        final double known = threat(c, ai);
        double worth = Math.max(Double.isNaN(known) ? 0 : known, c.getCMC() * 0.16);
        if (c.isCreature()) worth = Math.max(worth, (forge.ai.ComputerUtilCard.evaluateCreature(c) - 180) / 80.0);
        return c.isCommander() ? worth + 0.2 : worth;
    }

    /** Whether a counterspell on the stack is aimed at a spell of the AI's. */
    private static boolean countersSpellOf(final SpellAbility counter, final Player ai) {
        if (counter.getTargets() == null) return true;
        for (final SpellAbility s : counter.getTargets().getTargetSpells()) {
            if (s.getActivatingPlayer() == ai) return true;
        }
        return false;
    }

    /** Low on life or about to discard: no time to be choosy, Forge decides. */
    private static boolean pressed(final Player ai) {
        return ai.getLife() <= ai.getStartingLife() / 4 || ai.getCardsIn(ZoneType.Hand).size() > ai.getMaxHandSize();
    }

    /** How many cards in hand look like targeted removal or counterspells. */
    private static int removalInHand(final Player ai) {
        int n = 0;
        for (final Card h : ai.getCardsIn(ZoneType.Hand)) {
            for (final SpellAbility s : h.getSpells()) {
                if (s.usesTargeting() && s.getApi() != null && REMOVAL.contains(s.getApi())) {
                    n++;
                    break;
                }
            }
        }
        return n;
    }

    private static boolean aimedAt(final SpellAbility target, final Player ai) {
        for (SpellAbility s = target; s != null; s = s.getSubAbility()) {
            if (s.getTargets() == null) continue;
            for (final Object o : s.getTargets()) {
                if (o == ai) return true;
                if (o instanceof Card card && card.getController() == ai) return true;
            }
        }
        // untargeted sweepers and the like: anything that destroys, exiles or damages en masse
        final ApiType api = target.getApi();
        return api == ApiType.DestroyAll || api == ApiType.ChangeZoneAll || api == ApiType.DamageAll || api == ApiType.SacrificeAll;
    }

    private static Boolean decided(final SpellAbility sa, final Card c, final boolean now, final double t, final String why) {
        final Player ai = sa.getActivatingPlayer();
        if (!ai.getGame().isSimulationCopy()) {
            final String k = sa.getHostCard().getId() + ">" + c.getId();
            if (!Boolean.valueOf(now).equals(LOGGED.put(k, now))) {
                System.out.printf(Locale.ROOT, "[removal] %s %s %s at %s (threat %.2f: salt %s, %d damage dealt): %s%n",
                        ai.getName(), now ? "spends" : "holds", sa.getHostCard().getName(), c.getName(), t,
                        Double.isNaN(salt(c)) ? "unclear" : String.format(Locale.ROOT, "%.2f", salt(c)),
                        DEALT.getOrDefault(c.getId(), 0), why);
            }
        }
        return now;
    }
}
