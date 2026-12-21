package tabletop.bridge;

import forge.game.ability.AbilityUtils;
import forge.game.spellability.SpellAbility;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The amounts a spell or ability counts from the game, put in brackets after the words that say what they count:
 * Sorin, Ravenous Neonate's −1 "deals damage equal to the amount of life you gained this turn (5) to any target", and
 * "where X is the number of creature cards in your graveyard (4)". Used for the Stack's text and the target prompt.
 * Only amounts the card counts from the game as it is (Count$…), never ones known only as it resolves (what it
 * exiled, a chosen number) or already shown (X paid); nothing is added unless every such phrase in the text can be
 * matched with its amount, in order. The bracket follows a non-breaking space, so the client's tidying (which drops
 * Forge's " (12)" card ids) leaves it.
 */
final class Amounts {
    private Amounts() { }

    /** "equal to the amount of life you gained this turn", "equal to its power", "where X is the number of …" */
    private static final Pattern PHRASE = Pattern.compile(
            "(?:equal to|where [A-Z] is) (?:(?!equal to|where [A-Z] is)[^.,;:()\\n])+?(?=,| to | on | for | and | among |\\.|;|\\n|$)");
    /** what's only known as it resolves, or is already shown */
    private static final Pattern UNKNOWABLE = Pattern.compile(
            "xPaid|Remembered|Imprinted|Chosen|Triggered|Exiled|Revealed|Random|Sacrificed|Discarded|Milled|Targeted",
            Pattern.CASE_INSENSITIVE);

    /** The amounts counted from the game down the ability's chain, in order (empty when there are none). */
    static List<Integer> counted(final SpellAbility top) {
        final List<Integer> values = new ArrayList<>();
        for (SpellAbility sa = top; sa != null; sa = sa.getSubAbility()) {
            final Set<String> seen = new HashSet<>();
            for (final Map.Entry<String, String> e : sa.getMapParams().entrySet()) {
                final String v = e.getValue();
                if (v == null || !v.matches("[A-Za-z][A-Za-z0-9]*") || !sa.hasSVar(v) || !seen.add(v)) continue;
                final String def = sa.getSVar(v);
                if (!def.startsWith("Count$") || UNKNOWABLE.matcher(def).find()) continue;
                values.add(AbilityUtils.calculateAmount(sa.getHostCard(), v, sa));
            }
        }
        return values;
    }

    /** The text with each amount in brackets after its phrase; the text as it was when they can't be matched up. */
    static String annotate(final String text, final SpellAbility top) {
        if (text == null || top == null || !PHRASE.matcher(text).find()) return text;
        try {
            return annotate(text, counted(top));
        } catch (final RuntimeException e) {
            // (read off the game thread: if the game moved under it, the plain text will do)
            return text;
        }
    }

    static String annotate(final String text, final List<Integer> values) {
        if (text == null || values.isEmpty()) return text;
        final Matcher m = PHRASE.matcher(text);
        final List<Integer> ends = new ArrayList<>();
        while (m.find()) ends.add(m.end());
        if (ends.size() != values.size()) return text;
        final StringBuilder out = new StringBuilder(text);
        for (int i = ends.size() - 1; i >= 0; i--) {
            out.insert(ends.get(i), "\u00a0(" + values.get(i) + ")");
        }
        return out.toString();
    }
}
