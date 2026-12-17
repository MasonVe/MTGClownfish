package tabletop.bridge;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import forge.deck.CommanderBracketCalculator;
import forge.deck.Deck;

/**
 * A Commander deck's bracket, worked out from its cards by Forge's calculator (patched to the Commander Brackets update
 * of December 14, 2026: engine/patches/0012), with the cards that put it there.
 *
 * The paste screen shows the deck's owner the whole of it ({@link #describe}). At the table everyone sees each player's
 * bracket by their name, but not the cards behind it ({@link #tag}): those are the player's hidden information until
 * they're played.
 *
 * Brackets 1 (Exhibition) and 2 (Battlecruiser) allow the same cards and differ only in what the deck means to do, so a
 * deck the cards allow in either is "B1–2".
 */
final class Brackets {
    /** the bracket rules the calculator follows */
    static final String RULES = "December 14, 2026";

    private static final String[] NAMES = { "", "Exhibition", "Battlecruiser", "Clash", "High-Power", "Unlimited" };

    /** this game's players' tags, by name (as AiSkill and Printings keep theirs) */
    private static final Map<String, JsonObject> seats = new ConcurrentHashMap<>();

    private Brackets() { }

    static void reset() {
        seats.clear();
    }

    /** A player's deck at the start of a Commander game. */
    static void seat(final String player, final Deck deck) {
        if (deck == null) return;
        try {
            seats.put(player, tag(CommanderBracketCalculator.calculate(deck).getBracket()));
        } catch (final RuntimeException e) {
            System.err.println("[brackets] " + player + ": " + e);
        }
    }

    /** A deck's tag alone ({level, label, name}), without the cards behind it. */
    static JsonObject tagOf(final Deck deck) {
        return tag(CommanderBracketCalculator.calculate(deck).getBracket());
    }

    /** The player's tag for the table ({level, label, name}), or null (not a Commander game). */
    static JsonObject of(final String player) {
        return seats.get(player);
    }

    private static JsonObject tag(final int level) {
        final JsonObject o = new JsonObject();
        o.addProperty("level", level);
        o.addProperty("label", level <= 2 ? "B1–2" : "B" + level);
        o.addProperty("name", level <= 2 ? "Exhibition or Battlecruiser" : NAMES[level]);
        return o;
    }

    /**
     * The deck's bracket for its owner: the tag, the rules it was checked against, and what raised it, each reason
     * with the bracket it calls for, why, and the cards (or combos, "A + B").
     */
    static JsonObject describe(final Deck deck) {
        final CommanderBracketCalculator.Result r = CommanderBracketCalculator.calculate(deck);
        final JsonObject o = tag(r.getBracket());
        o.addProperty("rules", RULES);
        final JsonArray reasons = new JsonArray();

        final List<String> gc = r.getGamechangers();
        if (!gc.isEmpty()) {
            final int n = gc.size();
            reasons.add(reason(n > 6 ? 5 : n >= 4 ? 4 : 3, n + " Game Changer" + (n == 1 ? "" : "s"),
                    n > 6 ? "Bracket 4 allows up to six; more is Bracket 5."
                            : n >= 4 ? "Bracket 3 allows up to three; Bracket 4 up to six."
                            : "Brackets 1 and 2 allow none; Bracket 3 up to three.", gc));
        }
        final List<String> fast = r.getFastMana();
        if (!fast.isEmpty()) {
            reasons.add(reason(fast.size() > 3 ? 5 : 4, "Permanent fast mana",
                    fast.size() > 3 ? "Bracket 4 allows up to three of these Game Changers; more is Bracket 5."
                            : "These Game Changers aren't allowed in Bracket 3; Bracket 4 allows up to three.", fast));
        }
        if (!r.getMassLandDenial().isEmpty()) {
            reasons.add(reason(5, "Mass land denial", "Allowed only in Bracket 5.", r.getMassLandDenial()));
        }
        final List<String> combos = new ArrayList<>();
        for (final CommanderBracketCalculator.Combo c : r.getCombos()) combos.add(c.toString());
        if (!combos.isEmpty()) {
            reasons.add(reason(4, combos.size() + " two-card combo" + (combos.size() == 1 ? "" : "s"),
                    "Not allowed below Bracket 4.", combos));
        }
        final List<String> turns = new ArrayList<>(r.getExtraTurns());
        for (final String c : r.getChainedExtraTurns()) if (!turns.contains(c)) turns.add(c);
        if (turns.size() >= 2) {
            reasons.add(reason(4, turns.size() + " extra-turn cards", "More than one isn't allowed below Bracket 4.", turns));
        } else if (turns.size() == 1) {
            reasons.add(reason(0, "One extra-turn card", "Fine in any bracket: only more than one is limited.", turns));
        }
        o.add("reasons", reasons);
        return o;
    }

    private static JsonObject reason(final int bracket, final String title, final String why, final List<String> cards) {
        final JsonObject o = new JsonObject();
        o.addProperty("bracket", bracket);
        o.addProperty("title", title);
        o.addProperty("why", why);
        final JsonArray a = new JsonArray();
        cards.forEach(a::add);
        o.add("cards", a);
        return o;
    }
}
