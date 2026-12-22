package tabletop.bridge;

import forge.game.Game;
import forge.game.ability.ApiType;
import forge.game.card.CardCollection;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.TargetRestrictions;
import forge.player.LobbyPlayerHuman;
import forge.player.PlayerControllerHuman;
import org.apache.commons.lang3.tuple.ImmutablePair;

import java.util.ArrayList;
import java.util.List;

/**
 * The human seat, with one addition to Forge's controller: when a triggered ability of yours can't go on
 * the stack because it has no legal target (Phyrexian Delver entering with no creature card in your
 * graveyard), Forge drops it silently. Rule 603.3d, but easy to miss, so the player is told.
 */
final class BridgeHumanPlayer extends LobbyPlayerHuman {

    /*
     * Asking Forge what can be played (getAllPossibleAbilities) re-runs static abilities and freezes the game's
     * change tracker, so it must only happen on the game thread: done off it (while sending updates), it
     * collided with the AI's own evaluation and killed the game thread (the game hung "Waiting for…").
     * These are worked out each time you get priority, on the game thread, and read when updates are sent.
     */
    /* each per human seat (by player id), since several people can share a game online */
    /** battlefield cards with an X-targeted ability ready to use (Chthonian Nightmare) */
    private static final java.util.Map<Integer, java.util.Set<Integer>> READY_X = new java.util.concurrent.ConcurrentHashMap<>();
    /** the top card of the player's library, when they could play it right now (Bolas's Citadel) */
    private static final java.util.Map<Integer, Integer> PLAYABLE_TOP = new java.util.concurrent.ConcurrentHashMap<>();
    /** prepared permanents whose waiting spell copy the player could cast right now (Emeritus of Woe) */
    private static final java.util.Map<Integer, java.util.Set<Integer>> PREPARED_READY = new java.util.concurrent.ConcurrentHashMap<>();
    /** cards in exile the player could play right now (Forge's scan doesn't look in exile) */
    private static final java.util.Map<Integer, java.util.Set<Integer>> EXILE_READY = new java.util.concurrent.ConcurrentHashMap<>();
    /** cards the player could use right now that Forge's own scan turned down for mana it can't plan (life payments) */
    private static final java.util.Map<Integer, java.util.Set<Integer>> USABLE_READY = new java.util.concurrent.ConcurrentHashMap<>();

    /** battlefield cards Forge's scan misses that this player could use now: X-targeted abilities, prepared spells */
    static java.util.Set<Integer> readyCards(final int playerId) {
        final java.util.Set<Integer> all = new java.util.HashSet<>(READY_X.getOrDefault(playerId, java.util.Set.of()));
        all.addAll(PREPARED_READY.getOrDefault(playerId, java.util.Set.of()));
        all.addAll(EXILE_READY.getOrDefault(playerId, java.util.Set.of()));
        all.addAll(USABLE_READY.getOrDefault(playerId, java.util.Set.of()));
        all.remove(-1);
        return all;
    }

    /** The top of this player's library when they could play it right now, else -1. */
    static int playableTop(final int playerId) {
        return PLAYABLE_TOP.getOrDefault(playerId, -1);
    }

    /** A new game: nothing carried over from the last one (player ids are reused). */
    static void resetAll() {
        READY_X.clear();
        PLAYABLE_TOP.clear();
        PREPARED_READY.clear();
        EXILE_READY.clear();
        USABLE_READY.clear();
    }

    /** Tap all (double Z) for this controller, when it's a human seat here; what to tell the player, or null. */
    static String tapAllMana(final Object controller) {
        return controller instanceof Controller c ? c.tapAllMana() : "Tap all isn't available here";
    }

    /** OK is about to be pressed for this controller: on a convoke prompt with nothing picked, that's Auto. */
    static void noteOkPressed(final Object controller) {
        if (controller instanceof Controller c) c.noteOkPressed();
    }

    /** whose seat this is: their remembered answers (AutoDecisions) are kept with them, across games */
    private final Client client;

    BridgeHumanPlayer(final String name, final Client client) {
        super(name);
        this.client = client;
    }

    @Override
    public forge.player.AutoYieldStore getYieldStore() {
        return client != null ? client.yields : super.getYieldStore();
    }

    /** The optional trigger this controller is asking about right now (its auto-decision key), or null. */
    static String askingTrigger(final Object controller) {
        return controller instanceof Controller c ? c.askingTrigger : null;
    }

    /** "Pass until my next turn" (Pass Turn held down): start it, or stop it (Resume, or a plain Pass Turn). */
    static void untilNextTurn(final Object controller, final boolean on) {
        if (controller instanceof Controller c) c.setUntilNextTurn(on);
    }

    /** Whether the player is passing until their next turn. */
    static boolean passingUntilNextTurn(final Object controller) {
        return controller instanceof Controller c && c.untilNextTurnFrom >= 0;
    }

    @Override
    public Player createIngamePlayer(final Game game, final int id) {
        final Player player = new Player(forge.util.GuiDisplayUtil.personalizeHuman(getName()), game, id);
        player.setFirstController(new Controller(game, player, this));
        return player;
    }

    private static final class Controller extends PlayerControllerHuman {
        Controller(final Game game, final Player player, final LobbyPlayerHuman lobby) {
            super(game, player, lobby);
        }

        // ---- passing until your next turn -----------------------------------------------------------------

        /**
         * The turn "Pass until my next turn" was asked on, or -1. It's Forge's yield to a marker at your upkeep, but
         * that yield is interrupted (cleared) when an opponent casts a spell or attacks you, which over a table's
         * worth of turns would stop it almost at once: here it goes on, as MTGO's F6 does, through every opponent's
         * turn until yours begins. You're still asked whatever the game needs of you (blocks, targets, choices).
         */
        private volatile int untilNextTurnFrom = -1;

        void setUntilNextTurn(final boolean on) {
            if (!on) {
                untilNextTurnFrom = -1;
                return;
            }
            untilNextTurnFrom = getGame().getPhaseHandler().getTurn();
            armNextTurnMarker();
        }

        /** Forge's marker at your next upkeep (at or past it already this turn: the one after). */
        private void armNextTurnMarker() {
            final forge.game.player.PlayerView me = getPlayer().getView();
            final boolean atOrPast = forge.gamemodes.match.YieldController.isPriorityAtOrPastMarker(getGame().getView(), me, forge.game.phase.PhaseType.UPKEEP);
            sendYieldUpdate(new forge.gamemodes.match.YieldUpdate.SetMarker(me, forge.game.phase.PhaseType.UPKEEP, atOrPast));
        }

        /** At each of your priorities while passing until your next turn: done once it has come, else keep passing. */
        private void keepPassingUntilNextTurn() {
            if (untilNextTurnFrom < 0) return;
            final forge.game.phase.PhaseHandler ph = getGame().getPhaseHandler();
            if (ph.isPlayerTurn(getPlayer()) && ph.getTurn() > untilNextTurnFrom) {
                // your turn: done, and the yield ended here rather than left to Forge's marker. Set during your own
                // turn, that marker ends only if Forge looks at it exactly in your upkeep; when it didn't (a four-player
                // game's upkeep can go by without), it ran on through your whole turn
                untilNextTurnFrom = -1;
                if (getYieldController().isYieldActive()) getYieldController().clearActiveYieldAndDispatch();
            } else if (!getYieldController().isYieldActive()) {
                // an opponent's spell or attack interrupted the yield: it goes on
                armNextTurnMarker();
            }
        }

        // ---- mana: the wheel, tapping everything at once, and costs that needn't be confirmed ----------------

        /** "Tap all" (double Z): the mana abilities to play together; the prompt was handed the first of them */
        private volatile List<SpellAbility> tapAll;
        /** the colour each of those makes where it would ask (any colour, or one of a few), by ability */
        private final java.util.Map<SpellAbility, Byte> presetColours = new java.util.concurrent.ConcurrentHashMap<>();

        /**
         * A source with several mana abilities you could use (a dual land's {G} and {U}): picked on the wheel at
         * the source, not from a list. Anything else, or a mix with other abilities, is Forge's own choice.
         */
        @Override
        public SpellAbility getAbilityToPlay(final forge.game.card.Card hostCard, final List<SpellAbility> abilities, final forge.util.ITriggerEvent triggerEvent) {
            final SocketGuiGame gui = socketGui();
            if (gui != null && abilities.size() > 1) {
                final List<SpellAbility> legal = triggerEvent == null ? abilities : abilities.stream().filter(SpellAbility::canPlay).toList();
                if (legal.size() > 1 && legal.stream().allMatch(SpellAbility::isManaAbility)) {
                    final com.google.gson.JsonArray opts = new com.google.gson.JsonArray();
                    for (final SpellAbility sa : legal) {
                        opts.add(wheelOption(sa));
                    }
                    final int at = gui.manaWheel("Choose the mana to add", hostCard.getView(), opts, true);
                    return at < 0 ? null : legal.get(at);
                }
            }
            return super.getAbilityToPlay(hostCard, abilities, triggerEvent);
        }

        /** The colour a mana ability makes when it may make several: preset by "tap all", or on the wheel. */
        @Override
        public byte chooseColor(final String message, final SpellAbility sa, final forge.card.ColorSet colors) {
            if (sa != null && colors.countColors() > 1 && isMana(sa)) {
                final Byte preset = presetColours.get(sa.getRootAbility());
                if (preset != null && colors.hasAnyColor(preset)) {
                    return preset;
                }
                final SocketGuiGame gui = socketGui();
                if (gui != null) {
                    final List<forge.card.MagicColor.Color> list = new ArrayList<>(colors.getOrderedColors());
                    final com.google.gson.JsonArray opts = new com.google.gson.JsonArray();
                    for (final forge.card.MagicColor.Color c : list) {
                        opts.add(SocketGuiGame.manaOption("{" + c.getShortName() + "}", c.getTranslatedName(), false));
                    }
                    final forge.game.card.Card host = sa.getHostCard();
                    return list.get(gui.manaWheel("Choose the colour of mana to add", host == null ? null : host.getView(), opts, false)).getColorMask();
                }
            }
            return super.chooseColor(message, sa, colors);
        }

        private static boolean isMana(final SpellAbility sa) {
            return sa.isManaAbility() || sa.getRootAbility().isManaAbility();
        }

        /** How the wheel shows a mana ability: the mana it makes as symbols, and its text. */
        private static com.google.gson.JsonObject wheelOption(final SpellAbility sa) {
            final String text = sa.getDescription() == null || sa.getDescription().isBlank() ? sa.toUnsuppressedString() : sa.getDescription();
            for (SpellAbility part = sa; part != null; part = part.getSubAbility()) {
                final forge.game.spellability.AbilityManaPart mp = part.getManaPart();
                if (mp == null) {
                    continue;
                }
                try {
                    if (mp.isAnyMana()) {
                        return SocketGuiGame.manaOption("{W}{U}{B}{R}{G}", text, true);
                    }
                    if (mp.isComboMana()) {
                        final StringBuilder sb = new StringBuilder();
                        for (final String c : mp.getComboColors(part).trim().split("\\s+")) {
                            if (!c.isEmpty()) {
                                sb.append('{').append(forge.card.MagicColor.toShortString(forge.card.MagicColor.fromName(c))).append('}');
                            }
                        }
                        return SocketGuiGame.manaOption(sb.toString(), text, true);
                    }
                    final StringBuilder one = new StringBuilder();
                    for (final String token : mp.getOrigProduced().trim().split("\\s+")) {
                        if (!token.matches("[WUBRGC]")) {
                            return SocketGuiGame.manaOption(SocketGuiGame.producedIn(text), text, text.contains("} or {"));
                        }
                        one.append('{').append(token).append('}');
                    }
                    int amount = 1;
                    try {
                        amount = Math.max(1, Integer.parseInt(part.getParamOrDefault("Amount", "1").trim()));
                    } catch (final NumberFormatException ignored) {
                        // "X" and the like: shown once
                    }
                    return SocketGuiGame.manaOption(one.toString().repeat(Math.min(amount, 6)), text, false);
                } catch (final RuntimeException e) {
                    break;
                }
            }
            return SocketGuiGame.manaOption(SocketGuiGame.producedIn(text), text, text.contains("} or {"));
        }

        /**
         * Costs of an ability you activate yourself (a fetchland's life and sacrifice, a Horizon land's life) are
         * paid without "Pay 1 life?" / "Sacrifice Polluted Delta?" first: clicking it was the decision, and Undo
         * takes it back. Except a nonland permanent sacrificing itself for a non-mana ability: see ownActivationCost. Only the ability's own costs: a cost an effect asks of you ("unless you pay 2 life", an
         * opponent's tax) is a real choice and still asks, as does everything with Confirm activation costs on.
         */
        @Override
        public boolean confirmPayment(final forge.game.cost.CostPart costPart, final String question, final SpellAbility sa) {
            final SocketGuiGame gui = socketGui();
            if (gui != null && !gui.option("confirmCosts", false) && ownActivationCost(costPart, sa)) {
                return true;
            }
            return super.confirmPayment(costPart, question, sa);
        }

        private boolean ownActivationCost(final forge.game.cost.CostPart part, final SpellAbility sa) {
            if (part == null || sa == null || sa.isTrigger() || sa.getActivatingPlayer() != getPlayer()
                    || !(sa.isActivatedAbility() || sa.isManaAbility()) || sa.getPayCosts() == null) {
                return false;
            }
            // a permanent sacrificing itself for an ability that isn't mana (Dauthi Voidwalker, Sakura-Tribe Elder,
            // a Clue... but not a fetchland or a Treasure) is a card lost for good on one click, which Undo can't
            // bring back: that one still asks
            if (part instanceof forge.game.cost.CostSacrifice && part.payCostFromSource() && !sa.isManaAbility()
                    && sa.getHostCard() != null && !sa.getHostCard().isLand()) {
                return false;
            }
            // (what's paid is an adjusted copy of the ability's cost, so its parts are matched by kind and wording)
            for (final forge.game.cost.CostPart own : sa.getPayCosts().getCostParts()) {
                if (own == part || (own.getClass() == part.getClass() && String.valueOf(own).equals(String.valueOf(part)))) {
                    return true;
                }
            }
            return false;
        }

        /**
         * Tap all (double Z): every untapped land and non-creature mana source you control whose ability costs
         * only {T} adds its mana, all as one action. A source that could make several colours makes the one your
         * hand and commander need most that the rest hasn't covered; sources whose mana hurts (painlands' coloured
         * mana) use a painless ability if they have one. Sacrifices, life and mana-costing abilities are left alone.
         * Only while you hold priority. Returns what to tell the player when nothing happened, else null.
         */
        String tapAllMana() {
            if (!(getInputQueue().getInput() instanceof forge.gamemodes.match.input.InputPassPriority input)) {
                return "Tap all works while you have priority";
            }
            final Player me = getPlayer();
            // what the cards you could cast want, one count per coloured symbol
            final java.util.Map<Byte, Integer> want = new java.util.HashMap<>();
            final List<forge.game.card.Card> wanting = new ArrayList<>(me.getCardsIn(forge.game.zone.ZoneType.Hand));
            for (final forge.game.card.Card c : me.getCardsIn(forge.game.zone.ZoneType.Command)) {
                if (c.isCommander()) {
                    wanting.add(c);
                }
            }
            for (final forge.game.card.Card c : wanting) {
                for (final forge.card.mana.ManaCostShard shard : c.getManaCost()) {
                    for (final byte colour : forge.card.MagicColor.WUBRG) {
                        if ((shard.getColorMask() & colour) != 0) {
                            want.merge(colour, 1, Integer::sum);
                        }
                    }
                }
            }
            for (final forge.game.mana.Mana m : me.getManaPool()) {
                want.merge((byte) m.getColor(), -1, Integer::sum);
            }
            // per source: its usable abilities that cost only {T}, painless ones first
            final List<List<SpellAbility>> sources = new ArrayList<>();
            for (final forge.game.card.Card c : me.getCardsIn(forge.game.zone.ZoneType.Battlefield)) {
                if (c.isTapped() || (c.isCreature() && !c.isLand())) {
                    continue;
                }
                final List<SpellAbility> usable = new ArrayList<>();
                for (final SpellAbility ma : c.getManaAbilities()) {
                    if (onlyTaps(ma) && ma.canPlay()) {
                        usable.add(ma);
                    }
                }
                if (usable.isEmpty()) {
                    continue;
                }
                final List<SpellAbility> painless = usable.stream().filter(ma -> ma.getSubAbility() == null).toList();
                sources.add(painless.isEmpty() ? usable : painless);
            }
            if (sources.isEmpty()) {
                return "Nothing to tap for mana";
            }
            // single-colour sources first, so the flexible ones go where they're still needed
            sources.sort(java.util.Comparator.comparingInt(list -> colourChoices(list).size()));
            final List<SpellAbility> plan = new ArrayList<>();
            final java.util.Map<SpellAbility, Byte> colours = new java.util.HashMap<>();
            for (final List<SpellAbility> options : sources) {
                SpellAbility best = options.get(0);
                byte bestColour = 0;
                int bestWant = Integer.MIN_VALUE;
                for (final SpellAbility ma : options) {
                    for (final byte colour : colourChoices(List.of(ma))) {
                        final int w = want.getOrDefault(colour, 0);
                        if (w > bestWant) {
                            bestWant = w;
                            best = ma;
                            bestColour = colour;
                        }
                    }
                }
                plan.add(best);
                if (bestColour != 0) {
                    want.merge(bestColour, -1, Integer::sum);
                    colours.put(best, bestColour);
                }
            }
            presetColours.clear();
            presetColours.putAll(colours);
            tapAll = plan;
            input.selectAbility(plan.get(0));
            return null;
        }

        private static boolean onlyTaps(final SpellAbility ma) {
            final forge.game.cost.Cost cost = ma.getPayCosts();
            if (cost == null || !cost.hasTapCost()) {
                return false;
            }
            for (final forge.game.cost.CostPart part : cost.getCostParts()) {
                if (!(part instanceof forge.game.cost.CostTap)) {
                    return false;
                }
            }
            return true;
        }

        /** The colours these abilities could make (empty for colourless only). */
        private static List<Byte> colourChoices(final List<SpellAbility> abilities) {
            final List<Byte> out = new ArrayList<>();
            for (final SpellAbility ma : abilities) {
                for (SpellAbility part = ma; part != null; part = part.getSubAbility()) {
                    if (part.getManaPart() == null) {
                        continue;
                    }
                    for (final byte colour : forge.card.MagicColor.WUBRG) {
                        try {
                            if (!out.contains(colour) && part.getManaPart().canProduce(forge.card.MagicColor.toShortString(colour), part)) {
                                out.add(colour);
                            }
                        } catch (final RuntimeException ignored) {
                            // a source we can't read
                        }
                    }
                }
            }
            return out;
        }

        /**
         * Forge's "pass when there's nothing to do" ignores mana abilities, so a main phase whose only option
         * is a sacrifice outlet that makes mana (Soldevi Adnate, Ashnod's Altar) was passed straight through.
         * Sacrificing something is a real decision, so in your own main phase with an empty stack, when such an
         * ability is usable, auto-pass is held for this priority.
         */
        @Override
        public List<SpellAbility> chooseSpellAbilityToPlay() {
            final long checkStart = System.nanoTime();
            // a "tap all" played since the last time here: its colours are spent
            presetColours.clear();
            tapAll = null;
            flushHeldReveal();
            digs.clear();
            keepPassingUntilNextTurn();
            eachPlayer = null;
            nextDig = List.of();
            multi = null;
            final SocketGuiGame myGui = getGui() instanceof SocketGuiGame g ? g : null;
            // a loop: offered to repeat once spotted, and while it repeats your priority on its abilities is passed
            final LoopWatch loop = LoopWatch.of(getGame());
            loop.beforeDecision(getPlayer(), myGui);
            if (loop.passPriority(getPlayer())) {
                getGui().awaitNextInput();
                return null;
            }
            final boolean full = myGui != null && myGui.fullControl();
            if (!full && (passForSkip() || (myGui != null && myGui.option("autoPassOwn", false) && topIsMine()))) {
                getGui().awaitNextInput();
                return null;
            }
            final boolean stopped = full || oneTimeStop(myGui);
            // game thread: safe to evaluate abilities here; updates sent while you hold priority read these
            final int me = getPlayer().getId();
            final java.util.Set<Integer> readyX = java.util.Set.copyOf(readyXNow());
            final int playableTop = libraryTopPlayable();
            final java.util.Set<Integer> preparedReady = java.util.Set.copyOf(preparedNow());
            READY_X.put(me, readyX);
            PLAYABLE_TOP.put(me, playableTop);
            PREPARED_READY.put(me, preparedReady);
            final java.util.Set<Integer> exileReady = java.util.Set.copyOf(exileNow());
            EXILE_READY.put(me, exileReady);
            // a boast worth offering the moment it becomes usable (Baron Helmut Zemo after attacking): asked
            // once a turn, and a yes plays it as if the card had been clicked
            final SpellAbility boast = boastOffer();
            if (boast != null) {
                return new java.util.ArrayList<>(java.util.List.of(boast));
            }
            // and the live facts every snapshot carries (cards playable from exile, mana available): the
            // snapshots sent while you decide are mostly built off the game thread, where they can't be worked out
            Serializer.refreshLive(getGame());
            final forge.game.phase.PhaseHandler ph = getGame().getPhaseHandler();
            final boolean myMain = ph.isPlayerTurn(getPlayer()) && ph.getPhase() != null && ph.getPhase().isMain() && getGame().getStack().isEmpty();
            // a chance to respond: something is on the stack (an opponent's spell, ability or trigger), or this is
            // one of the steps the table stops at (declare attackers, end of turn...); elsewhere the step is
            // skipped whatever the player holds
            final boolean responding = !getGame().getStack().isEmpty();
            final boolean atStop = ph.getPlayerTurn() != null && ph.getPhase() != null
                    && !getGui().isUiSetToSkipPhase(ph.getPlayerTurn().getView(), ph.getPhase());
            final boolean chance = responding || atStop;
            // Forge passes for you when its own scan finds nothing you could do, and that scan prices costs with
            // the AI's mana planner, which turns down costs you can pay (Phyrexian mana and K'rrik's {B} with
            // life): look again, more generously, before letting it pass. A yield you asked for still wins.
            final java.util.Set<Integer> usable = chance && !getYieldController().isYieldActive() ? usableNow() : java.util.Set.of();
            USABLE_READY.put(me, usable);
            // cards castable from exile hold only a real chance to use them (an instant sitting in exile would
            // otherwise stop auto-pass at every step)
            final boolean hold = stopped || sacrificeOutletReady() || playableTop >= 0 || !preparedReady.isEmpty() || (!readyX.isEmpty() && getGame().getStack().isEmpty())
                    || ((myMain || chance) && !exileReady.isEmpty()) || !usable.isEmpty();
            final forge.gamemodes.match.YieldController yc = getYieldController();
            if (hold) {
                yc.setPref(forge.localinstance.properties.ForgePreferences.FPref.YIELD_AUTO_PASS_NO_ACTIONS, "false");
            }
            // the bridge's own look at what you could do, for the engine log's per-turn timing (Perf)
            Perf.check(System.nanoTime() - checkStart);
            try {
                final List<SpellAbility> chosen = super.chooseSpellAbilityToPlay();
                // "tap all": the prompt was given the first of the abilities; play every one of them
                final List<SpellAbility> all = tapAll;
                tapAll = null;
                if (all != null && chosen != null && chosen.size() == 1 && chosen.get(0) == all.get(0)) {
                    return new ArrayList<>(all);
                }
                return chosen;
            } finally {
                if (hold) {
                    yc.setPref(forge.localinstance.properties.ForgePreferences.FPref.YIELD_AUTO_PASS_NO_ACTIONS, "true");
                }
            }
        }

        /**
         * An optional trigger of yours ("you may"): while a loop it's part of is being repeated, answered as you
         * answered it before; otherwise asked, and the answer noted so a loop can be spotted.
         */
        @Override
        public boolean confirmTrigger(final forge.game.trigger.WrappedAbility wrapper) {
            final LoopWatch loop = LoopWatch.of(getGame());
            loop.beforeDecision(getPlayer(), socketGui());
            final Boolean repeat = loop.triggerAnswer(getPlayer(), wrapper);
            if (repeat != null) {
                return repeat;
            }
            // the prompt offers "Always yes" / "Always no" for this trigger while it's being asked
            askingTrigger = wrapper.yieldKey();
            final boolean yes;
            try {
                yes = super.confirmTrigger(wrapper);
            } finally {
                askingTrigger = null;
            }
            loop.answered(wrapper, yes);
            return yes;
        }

        /** the optional trigger being asked about (its auto-decision key), while it is */
        private volatile String askingTrigger;

        /** Your own spell or ability is what resolves next. */
        private boolean topIsMine() {
            final forge.game.spellability.SpellAbilityStackInstance top = getGame().getStack().peek();
            return top != null && top.getSpellAbility().getActivatingPlayer() == getPlayer();
        }

        /** A one-time stop for this step: holds it whatever there is to do, then is taken off. */
        private boolean oneTimeStop(final SocketGuiGame gui) {
            final forge.game.phase.PhaseHandler ph = getGame().getPhaseHandler();
            if (gui == null || ph.getPhase() == null || ph.getPlayerTurn() == null || !getGame().getStack().isEmpty()) {
                return false;
            }
            final String key = ph.getTurn() + "|" + ph.getPhase();
            if (key.equals(gui.heldStop)) {
                return true;
            }
            final boolean mine = ph.isPlayerTurn(getPlayer());
            if (!"once".equals(gui.stopAt(mine, ph.getPhase()))) {
                return false;
            }
            gui.heldStop = key;
            gui.stopUsed(mine, ph.getPhase());
            return true;
        }

        /** Scries and surveils waiting on the stack (instance ids) the player chose to skip, happy with the top of the library. */
        private final java.util.Set<Integer> skipped = new java.util.HashSet<>();
        /** the top of the library they were happy with, topmost first (card ids) */
        private List<Integer> keptTop = List.of();

        @Override
        public ImmutablePair<CardCollection, CardCollection> arrangeForScry(final CardCollection topN) {
            final ImmutablePair<CardCollection, CardCollection> a = arrange(topN, ApiType.Scry, "Scry", "bottom");
            return a != null ? a : super.arrangeForScry(topN);
        }

        @Override
        public ImmutablePair<CardCollection, CardCollection> arrangeForSurveil(final CardCollection topN) {
            final ImmutablePair<CardCollection, CardCollection> a = arrange(topN, ApiType.Surveil, "Surveil", "graveyard");
            return a != null ? a : super.arrangeForSurveil(topN);
        }

        private ImmutablePair<CardCollection, CardCollection> arrange(final CardCollection topN, final ApiType api, final String verb, final String away) {
            // another player choosing for this one keeps Forge's own prompts
            if (topN.isEmpty() || !(getGui() instanceof SocketGuiGame gui)) {
                return null;
            }
            getGame().getUndoManager().barrier(verb);
            final forge.game.spellability.SpellAbilityStackInstance now =
                    getGame().getStack().isResolving() ? getGame().getStack().peek() : null;
            final CardCollection toTop = new CardCollection();
            final CardCollection toAway = new CardCollection();
            // skipped, and these are still the cards they were happy with: kept as they are
            if (now != null && skipped.contains(now.getId()) && isKept(topN)) {
                toTop.addAll(topN);
                return ImmutablePair.of(toTop, toAway);
            }
            final List<forge.game.spellability.SpellAbilityStackInstance> waiting = new ArrayList<>();
            for (final forge.game.spellability.SpellAbilityStackInstance si : getGame().getStack()) {
                if (si != now && si.getSpellAbility().getActivatingPlayer() == getPlayer() && has(si.getSpellAbility(), api)) {
                    waiting.add(si);
                }
            }
            final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
            for (final forge.game.card.Card c : topN) {
                byView.put(c.getView(), c);
            }
            final SocketGuiGame.Placed answer;
            final boolean grave = "graveyard".equals(away);
            final int n = topN.size();
            tempShowCards(topN);
            try {
                answer = gui.place(verb + " " + n, new ArrayList<>(byView.keySet()), List.of(
                        new SocketGuiGame.Place("Top of library", "top", 0, n, true, null),
                        new SocketGuiGame.Place(grave ? "Graveyard" : "Bottom of library", away, 0, n, !grave, null)), 0, verb, waiting.size());
            } finally {
                endTempShowCards();
            }
            answer.places().get(0).forEach(v -> toTop.add(byView.get(v)));
            answer.places().get(1).forEach(v -> toAway.add(byView.get(v)));
            skipped.clear();
            keptTop = List.of();
            if (answer.skip() && !toTop.isEmpty()) {
                waiting.forEach(si -> skipped.add(si.getId()));
                final List<Integer> ids = new ArrayList<>();
                toTop.forEach(c -> ids.add(c.getId()));
                keptTop = List.copyOf(ids);
            }
            return ImmutablePair.of(toTop, toAway);
        }

        // ---- the other "look at cards and put them somewhere" effects -------------------------------------

        /** cards whose order in the library was settled in a dialog already: their ids, first drawn first, and which end */
        private record Settled(List<Integer> ids, boolean top) { }

        private final List<Settled> digs = new ArrayList<>();
        /** the second pick of a two-part look (Telling Time), settled along with the first */
        private List<Integer> nextDig = List.of();

        private SocketGuiGame socketGui() {
            return getGui() instanceof SocketGuiGame g ? g : null;
        }

        private static String placeName(final forge.game.zone.ZoneType z, final boolean top) {
            return switch (z) {
                case Library -> top ? "Top of library" : "Bottom of library";
                case Hand -> "Hand";
                case Battlefield -> "Battlefield";
                case Graveyard -> "Graveyard";
                case Exile -> "Exile";
                default -> z.getTranslatedName();
            };
        }

        private static String placeKind(final forge.game.zone.ZoneType z, final boolean top) {
            return switch (z) {
                case Library -> top ? "top" : "bottom";
                case Graveyard, Exile -> "graveyard";
                case Hand, Battlefield -> "hand";
                default -> "other";
            };
        }

        private static forge.game.zone.ZoneType zoneOf(final SpellAbility sa, final String param, final forge.game.zone.ZoneType byDefault) {
            return sa.hasParam(param) ? forge.game.zone.ZoneType.smartValueOf(sa.getParam(param)) : byDefault;
        }

        private static boolean onTop(final SpellAbility sa, final String param) {
            return sa.hasParam(param) && Integer.parseInt(sa.getParam(param)) >= 0;
        }

        /**
         * "Look at the top four cards, put one into your hand and the rest on the bottom in any order": Forge asks
         * for the pick, then for the order of the rest; here it's one dialog. The cards looked at are all shown,
         * the ones that can't be picked too. Telling Time's second part (one on top, one on the bottom) joins it.
         */
        @Override
        public <T extends forge.game.GameEntity> List<T> chooseEntitiesForEffect(final forge.util.collect.FCollectionView<T> optionList, final int min, final int max,
                final forge.game.player.DelayedReveal delayedReveal, final SpellAbility sa, final String title, final Player targetedPlayer, final java.util.Map<String, Object> params) {
            final List<T> chosen = digChoice(optionList, min, max, delayedReveal, sa, targetedPlayer);
            return chosen != null ? chosen : super.chooseEntitiesForEffect(optionList, min, max, delayedReveal, sa, title, targetedPlayer, params);
        }

        private <T extends forge.game.GameEntity> List<T> digChoice(final forge.util.collect.FCollectionView<T> valid, final int min, final int max,
                final forge.game.player.DelayedReveal delayedReveal, final SpellAbility sa, final Player p) {
            final SocketGuiGame gui = socketGui();
            if (gui == null || sa == null || sa.getApi() != ApiType.Dig || p == null || valid.isEmpty() || sa.hasParam("SourceZone")
                    || sa.hasParam("FromBottom") || sa.hasParam("NoLooking") || sa.hasParam("Choser")) {
                return null;
            }
            try {
                if (!nextDig.isEmpty()) {
                    final List<T> settled = new ArrayList<>();
                    for (final int id : nextDig) {
                        for (final T t : valid) {
                            if (t.getId() == id) { settled.add(t); }
                        }
                    }
                    nextDig = List.of();
                    if (settled.size() >= min && settled.size() <= max) {
                        return settled;
                    }
                }
                final int num = forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("DigNum"), sa);
                final CardCollection all = p.getTopXCardsFromLibrary(num);
                final boolean seesAll = delayedReveal != null || "True".equalsIgnoreCase(sa.getParam("Reveal")) || valid.size() == all.size();
                for (final T t : valid) {
                    if (!(t instanceof forge.game.card.Card c) || !all.contains(c)) {
                        return null;
                    }
                }
                if (!seesAll) {
                    return null;
                }
                final forge.game.zone.ZoneType to = zoneOf(sa, "DestinationZone", forge.game.zone.ZoneType.Hand);
                final forge.game.zone.ZoneType rest = zoneOf(sa, "DestinationZone2", forge.game.zone.ZoneType.Library);
                final boolean toTop = onTop(sa, "LibraryPosition");
                final boolean restTop = onTop(sa, "LibraryPosition2");
                final boolean random = sa.hasParam("RestRandomOrder");
                final boolean orderRest = rest == forge.game.zone.ZoneType.Library && !random && !sa.hasParam("SkipReorder");
                final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
                all.forEach(c -> byView.put(c.getView(), c));
                final java.util.Set<forge.game.card.CardView> legal = new java.util.HashSet<>();
                valid.forEach(t -> legal.add(((forge.game.card.Card) t).getView()));
                final List<SocketGuiGame.Place> places = new ArrayList<>();
                places.add(new SocketGuiGame.Place(placeName(to, toTop), placeKind(to, toTop), min, Math.min(max, all.size()),
                        to == forge.game.zone.ZoneType.Library && max > 1, legal));
                // Telling Time: what's left is looked at again, some of it to the top and the rest to the bottom
                final SpellAbility sub = sa.getSubAbility();
                int second = 0;
                if (sa.hasParam("SkipReorder") && restTop && rest == forge.game.zone.ZoneType.Library && min == max && sub != null && sub.getApi() == ApiType.Dig
                        && zoneOf(sub, "DestinationZone", forge.game.zone.ZoneType.Hand) == forge.game.zone.ZoneType.Library && onTop(sub, "LibraryPosition")
                        && zoneOf(sub, "DestinationZone2", forge.game.zone.ZoneType.Library) == forge.game.zone.ZoneType.Library && !onTop(sub, "LibraryPosition2")
                        && !sub.hasParam("ChangeValid") && all.size() == num
                        && forge.game.ability.AbilityUtils.calculateAmount(sub.getHostCard(), sub.getParam("DigNum"), sub) == num - min) {
                    second = forge.game.ability.AbilityUtils.calculateAmount(sub.getHostCard(), sub.getParamOrDefault("ChangeNum", "1"), sub);
                    places.add(new SocketGuiGame.Place("Top of library", "top", second, second, second > 1, null));
                    places.add(new SocketGuiGame.Place("Bottom of library", "bottom", 0, all.size(), true, null));
                } else {
                    final String name = placeName(rest, restTop) + (random && rest == forge.game.zone.ZoneType.Library ? " (random order)" : "");
                    places.add(new SocketGuiGame.Place(name, placeKind(rest, restTop), 0, all.size(), orderRest, null));
                }
                heldReveal = null;
                final SocketGuiGame.Placed a;
                tempShowCards(all);
                try {
                    final String host = sa.getHostCard() == null ? "" : sa.getHostCard().getTranslatedName();
                    a = gui.place(host.isEmpty() ? "Put each card somewhere" : host, new ArrayList<>(byView.keySet()), places, places.size() - 1, null, 0);
                } finally {
                    endTempShowCards();
                }
                final List<T> chosen = new ArrayList<>();
                for (final forge.game.card.CardView v : a.places().get(0)) {
                    @SuppressWarnings("unchecked") final T t = (T) byView.get(v);
                    chosen.add(t);
                }
                if (to == forge.game.zone.ZoneType.Library) {
                    digs.add(new Settled(ids(a.places().get(0)), toTop));
                }
                if (second > 0) {
                    nextDig = ids(a.places().get(1));
                    digs.add(new Settled(ids(a.places().get(1)), true));
                    digs.add(new Settled(ids(a.places().get(2)), false));
                } else if (orderRest) {
                    digs.add(new Settled(ids(a.places().get(1)), restTop));
                }
                return chosen;
            } catch (final RuntimeException e) {
                return null; // an effect put together some other way: Forge's own prompts
            }
        }

        private static List<Integer> ids(final List<forge.game.card.CardView> cards) {
            final List<Integer> out = new ArrayList<>();
            cards.forEach(c -> out.add(c.getId()));
            return out;
        }

        /**
         * Several cards going to one end of a library, in the player's order. Forge's own prompt says "closest to
         * top" for effects that put them on the bottom (Impulse), which turned the order around.
         */
        @Override
        public forge.game.card.CardCollectionView orderMoveToZoneList(final forge.game.card.CardCollectionView cards, final forge.game.zone.ZoneType destinationZone, final SpellAbility source) {
            final SocketGuiGame gui = socketGui();
            if (gui == null || destinationZone != forge.game.zone.ZoneType.Library || cards.size() < 2
                    || (source != null && source.getApi() == ApiType.ReorderZone)) {
                return super.orderMoveToZoneList(cards, destinationZone, source);
            }
            final java.util.Map<Integer, forge.game.card.Card> byId = new java.util.LinkedHashMap<>();
            cards.forEach(c -> byId.put(c.getId(), c));
            List<Integer> drawOrder = null;
            boolean top = endIsTop(source);
            for (final Settled s : digs) {
                if (s.ids().size() == byId.size() && byId.keySet().containsAll(s.ids())) {
                    drawOrder = s.ids();
                    top = s.top();
                    digs.remove(s);
                    break;
                }
            }
            if (drawOrder == null) {
                final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
                cards.forEach(c -> byView.put(c.getView(), c));
                tempShowCards(cards);
                try {
                    drawOrder = ids(gui.place(top ? "Put these on top of the library" : "Put these on the bottom of the library",
                            new ArrayList<>(byView.keySet()),
                            List.of(new SocketGuiGame.Place(top ? "Top of library" : "Bottom of library", top ? "top" : "bottom", cards.size(), cards.size(), true, null)),
                            0, null, 0).places().get(0));
                } finally {
                    endTempShowCards();
                }
            }
            // they're moved one at a time: to the top, the last one moved is the first drawn; to the bottom, the last
            final CardCollection out = new CardCollection();
            drawOrder.forEach(id -> out.add(byId.get(id)));
            if (top) {
                java.util.Collections.reverse(out);
            }
            return out;
        }

        /** Which end of the library an effect puts cards on. */
        private boolean endIsTop(final SpellAbility source) {
            if (source != null && source.getApi() == ApiType.Dig) {
                final boolean first = zoneOf(source, "DestinationZone", forge.game.zone.ZoneType.Hand) == forge.game.zone.ZoneType.Library;
                final boolean rest = zoneOf(source, "DestinationZone2", forge.game.zone.ZoneType.Library) == forge.game.zone.ZoneType.Library;
                return onTop(source, rest || !first ? "LibraryPosition2" : "LibraryPosition");
            }
            return orderedMoveToTopOfLibrary(forge.game.zone.ZoneType.Library, source);
        }

        /** Manifest dread: one of the two is manifested, the other goes to the graveyard. */
        @Override
        public <T extends forge.game.GameEntity> T chooseSingleEntityForEffect(final forge.util.collect.FCollectionView<T> optionList, final forge.game.player.DelayedReveal delayedReveal,
                final SpellAbility sa, final String title, final boolean isOptional, final Player targetedPlayer, final java.util.Map<String, Object> params) {
            final SocketGuiGame gui = socketGui();
            if (gui != null && sa != null && sa.getApi() == ApiType.ManifestDread && optionList.size() > 1) {
                final java.util.Map<forge.game.card.CardView, T> byView = new java.util.LinkedHashMap<>();
                final CardCollection cards = new CardCollection();
                for (final T t : optionList) {
                    if (t instanceof forge.game.card.Card c) {
                        byView.put(c.getView(), t);
                        cards.add(c);
                    }
                }
                tempShowCards(cards);
                try {
                    return byView.get(gui.place("Manifest dread", new ArrayList<>(byView.keySet()), List.of(
                            new SocketGuiGame.Place("Manifest face down", "hand", 1, 1, false, null),
                            new SocketGuiGame.Place("Graveyard", "graveyard", 0, cards.size(), false, null)), 1, null, 0).places().get(0).get(0));
                } finally {
                    endTempShowCards();
                }
            }
            return super.chooseSingleEntityForEffect(optionList, delayedReveal, sa, title, isOptional, targetedPlayer, params);
        }

        /** Cards about to be revealed to this player, held back because the dialog that follows shows them anyway. */
        private Runnable heldReveal;
        /** the stack item whose reveal was held (a later one in the same effect is shown) */
        private int heldFor = -1;

        private void flushHeldReveal() {
            final Runnable r = heldReveal;
            heldReveal = null;
            if (r != null) {
                r.run();
            }
        }

        @Override
        protected void reveal(final forge.game.card.CardCollectionView cards, final forge.game.zone.ZoneType zone, final forge.game.player.PlayerView owner, final String message, final boolean addSuffix) {
            if (socketGui() != null && !cards.isEmpty() && shownByNextChoice(cards, zone, owner)) {
                final CardCollection copy = new CardCollection(cards);
                heldReveal = () -> super.reveal(copy, zone, owner, message, addSuffix);
                return;
            }
            super.reveal(cards, zone, owner, message, addSuffix);
        }

        private boolean shownByNextChoice(final forge.game.card.CardCollectionView cards, final forge.game.zone.ZoneType zone, final forge.game.player.PlayerView owner) {
            try {
                final forge.game.zone.MagicStack stack = getGame().getStack();
                if (!stack.isResolving() || stack.peek() == null) {
                    return false;
                }
                final int item = stack.peek().getId();
                for (SpellAbility sa = stack.peekAbility(); sa != null; sa = sa.getSubAbility()) {
                    if (sa.getActivatingPlayer() != getPlayer()) {
                        continue;
                    }
                    if (sa.getApi() == ApiType.Explore && zone == forge.game.zone.ZoneType.Library && cards.size() == 1
                            && owner.getId() == getPlayer().getId() && !cards.get(0).isLand()) {
                        return true;
                    }
                    if (item == heldFor) {
                        continue;
                    }
                    if (sa.getApi() == ApiType.Dig && zone == forge.game.zone.ZoneType.Library && "True".equalsIgnoreCase(sa.getParam("Reveal"))
                            && !sa.hasParam("RandomChange") && !sa.hasParam("WithTotalCMC") && !sa.hasParam("ForEachColorPair") && !sa.hasParam("WithDifferentPowers")
                            && !sa.hasParam("SourceZone") && !sa.hasParam("FromBottom") && !sa.hasParam("Choser") && !sa.hasParam("PromptToSkipOptionalAbility")
                            && !sa.hasParam("ForceReveal") && !sa.hasParam("ForceRevealToController") && !sa.hasParam("WithMayLook")
                            && !"All".equalsIgnoreCase(sa.getParam("ChangeNum"))
                            && cards.size() == forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("DigNum"), sa)
                            && (!sa.hasParam("ChangeValid") || !forge.game.card.CardLists.getValidCards(cards, sa.getParam("ChangeValid"), getPlayer(), sa.getHostCard(), sa).isEmpty())) {
                        heldFor = item;
                        return true;
                    }
                    if (sa.getApi() == ApiType.Discard && zone == forge.game.zone.ZoneType.Hand && owner.getId() != getPlayer().getId()
                            && ("RevealYouChoose".equals(sa.getParam("Mode")) || "LookYouChoose".equals(sa.getParam("Mode")))) {
                        heldFor = item;
                        return true;
                    }
                }
            } catch (final RuntimeException ignored) {
                // can't tell: shown as usual
            }
            return false;
        }

        /**
         * Cards for a cost (Escape's "exile eight other cards from your graveyard", Delve aside): Forge asks for none up
         * to all of them, since a cost that's being cast may be backed out of, but fewer than all of them calls the spell
         * off without a word. The dialog says so: all of them, or none to back out.
         */
        @Override
        public java.util.List<forge.game.card.Card> chooseCardsForZoneChange(final forge.game.zone.ZoneType destination, final java.util.List<forge.game.zone.ZoneType> origin,
                final SpellAbility sa, final CardCollection fetchList, final int min, final int max, final forge.game.player.DelayedReveal delayedReveal,
                final String selectPrompt, final Player decider) {
            final boolean cost = min == 0 && max > 1 && StackWalker.getInstance().walk(frames -> frames.limit(12)
                    .anyMatch(f -> f.getClassName().equals("forge.player.HumanCostDecision")));
            if (cost) SocketGuiGame.ALL_OR_NONE.set(true);
            try {
                return super.chooseCardsForZoneChange(destination, origin, sa, fetchList, min, max, delayedReveal, selectPrompt, decider);
            } finally {
                if (cost) SocketGuiGame.ALL_OR_NONE.remove();
            }
        }

        /** An opponent's hand you choose from: all of it in one dialog, what can't be chosen dimmed. */
        @Override
        public forge.game.card.CardCollectionView chooseCardsToDiscardFrom(final Player p, final SpellAbility sa, final CardCollection valid, final int min, final int max,
                final forge.game.player.DelayedReveal delayedReveal) {
            final SocketGuiGame gui = socketGui();
            if (gui == null || p == getPlayer() || valid.isEmpty()) {
                return super.chooseCardsToDiscardFrom(p, sa, valid, min, max, delayedReveal);
            }
            heldReveal = null;
            // the cards this effect revealed (the whole hand, for Thoughtseize), then any valid card not among them
            final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
            if (delayedReveal != null) {
                for (final forge.game.card.CardView v : delayedReveal.getCards()) {
                    final forge.game.card.Card c = p.getGame().findById(v.getId());
                    if (c != null) byView.put(c.getView(), c);
                }
            }
            valid.forEach(c -> byView.putIfAbsent(c.getView(), c));
            final java.util.Set<forge.game.card.CardView> legal = new java.util.HashSet<>();
            valid.forEach(c -> legal.add(c.getView()));
            final int most = Math.min(max, valid.size());
            final String what = most == 1 ? "a card" : min == most ? most + " cards" : "up to " + most + " cards";
            final CardCollection out = new CardCollection();
            tempShowCards(byView.values());
            try {
                gui.pickAmong("Choose " + what + " for " + p.getName() + " to discard", new ArrayList<>(byView.keySet()), legal, Math.min(min, most), most)
                        .forEach(v -> out.add(byView.get(v)));
            } finally {
                endTempShowCards();
            }
            return out;
        }

        /** "for each player, choose a card in that player's graveyard", chosen together and handed over player by player */
        private record EachPlayer(SpellAbility sa, int item, java.util.Map<Integer, forge.game.card.Card> byPlayer) { }

        private EachPlayer eachPlayer;

        /**
         * Breach the Multiverse and friends: Forge asks once per player, about "this player's graveyard" without
         * saying whose. Here every graveyard is in one dialog, a section each, and one card is taken from each.
         */
        @Override
        public forge.game.card.CardCollectionView chooseCardsForEffect(final forge.game.card.CardCollectionView sourceList, final SpellAbility sa, final String title,
                final int min, final int max, final boolean isOptional, final java.util.Map<String, Object> params) {
            final CardCollection one = onePerPlayer(sourceList, sa, min, max);
            return one != null ? one : super.chooseCardsForEffect(sourceList, sa, title, min, max, isOptional, params);
        }

        private CardCollection onePerPlayer(final forge.game.card.CardCollectionView sourceList, final SpellAbility sa, final int min, final int max) {
            final SocketGuiGame gui = socketGui();
            try {
                final forge.game.zone.MagicStack stack = getGame().getStack();
                if (gui == null || sa == null || sa.getApi() != ApiType.ChooseCard || max != 1 || !stack.isResolving() || stack.peek() == null
                        || !"Graveyard".equals(sa.getParam("ChoiceZone")) || !sa.getParamOrDefault("Choices", "").contains("RememberedPlayerCtrl")) {
                    return null;
                }
                final forge.game.card.Card host = sa.getHostCard();
                final int item = stack.peek().getId();
                final Player now = remembered(host);
                if (now == null) {
                    return null;
                }
                if (eachPlayer == null || eachPlayer.sa() != sa || eachPlayer.item() != item) {
                    // the loop this choice is in: the players it goes over
                    SpellAbility loop = stack.peekAbility();
                    while (loop != null && !(loop.getApi() == ApiType.RepeatEach && loop.hasParam("RepeatPlayers"))) {
                        loop = loop.getSubAbility();
                    }
                    if (loop == null || loop.hasParam("RepeatOptionalForEachPlayer") || loop.hasParam("NextTurnForEachPlayer")) {
                        return null;
                    }
                    final CardCollection all = new CardCollection();
                    final List<Player> players = new ArrayList<>(forge.game.ability.AbilityUtils.getDefinedPlayers(host, loop.getParam("RepeatPlayers"), loop));
                    if (players.isEmpty() || players.get(0) != now) {
                        return null; // partway through already
                    }
                    int groups = 0;
                    for (final Player p : players) {
                        host.removeRemembered(now);
                        host.addRemembered(p);
                        final forge.game.card.CardCollectionView theirs;
                        try {
                            theirs = forge.game.card.CardLists.getValidCards(getGame().getCardsIn(forge.game.zone.ZoneType.Graveyard), sa.getParam("Choices"), getPlayer(), host, sa);
                        } finally {
                            host.removeRemembered(p);
                            host.addRemembered(now);
                        }
                        if (!theirs.isEmpty()) {
                            groups++;
                        }
                        all.addAll(theirs);
                    }
                    if (groups < 2) {
                        return null;
                    }
                    final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
                    all.forEach(c -> byView.put(c.getView(), c));
                    final java.util.Map<Integer, forge.game.card.Card> picks = new java.util.HashMap<>();
                    gui.pickOnePerPlayer("Choose a card in each graveyard", new ArrayList<>(byView.keySet()), min == 0 ? 0 : groups, groups)
                            .forEach(v -> picks.put(byView.get(v).getOwner().getId(), byView.get(v)));
                    eachPlayer = new EachPlayer(sa, item, picks);
                }
                final forge.game.card.Card mine = eachPlayer.byPlayer().get(now.getId());
                if (mine != null && sourceList.contains(mine)) {
                    return new CardCollection(mine);
                }
                return min == 0 ? new CardCollection() : null;
            } catch (final RuntimeException e) {
                return null; // put together some other way: Forge's own prompts
            }
        }

        private static Player remembered(final forge.game.card.Card host) {
            for (final Object o : host.getRemembered()) {
                if (o instanceof Player p) {
                    return p;
                }
            }
            return null;
        }

        /** the cards of a "search for cards with different names", chosen in one dialog and handed over one at a time */
        private record Multi(SpellAbility sa, java.util.ArrayDeque<forge.game.card.Card> left) { }

        private Multi multi;

        @Override
        public forge.game.card.Card chooseSingleCardForZoneChange(final forge.game.zone.ZoneType destination, final List<forge.game.zone.ZoneType> origin, final SpellAbility sa,
                final CardCollection fetchList, final forge.game.player.DelayedReveal delayedReveal, final String selectPrompt, final boolean isOptional, final Player decider) {
            final SocketGuiGame gui = socketGui();
            if (gui != null && multi != null && multi.sa() == sa) {
                final forge.game.card.Card c = multi.left().poll();
                return c != null && fetchList.contains(c) ? c : null;
            }
            if (gui != null && sa != null && sa.getApi() == ApiType.ChangeZone && isOptional && sa.hasParam("DifferentNames") && !sa.hasParam("DifferentCMC")
                    && !sa.hasParam("DifferentPower") && !sa.hasParam("ShareLandType") && !sa.hasParam("WithTotalCMC") && !sa.hasParam("WithTotalPower")
                    && !sa.hasParam("WithTotalCardTypes") && selectPrompt != null && selectPrompt.matches("(?s).*\\(1 / \\d+\\)")) {
                final int num = Integer.parseInt(selectPrompt.replaceFirst("(?s).*\\(1 / (\\d+)\\)", "$1"));
                final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
                fetchList.forEach(c -> byView.put(c.getView(), c));
                final java.util.ArrayDeque<forge.game.card.Card> picked = new java.util.ArrayDeque<>();
                tempShowCards(fetchList);
                try {
                    final java.util.Set<String> names = new java.util.HashSet<>();
                    for (final forge.game.card.CardView v : gui.pickAmong("Choose up to " + num + " cards with different names", new ArrayList<>(byView.keySet()), byView.keySet(), 0, num, true)) {
                        if (names.add(byView.get(v).getName())) {
                            picked.add(byView.get(v));
                        }
                    }
                } finally {
                    endTempShowCards();
                }
                multi = new Multi(sa, picked);
                return multi.left().poll();
            }
            return super.chooseSingleCardForZoneChange(destination, origin, sa, fetchList, delayedReveal, selectPrompt, isOptional, decider);
        }

        @Override
        public boolean confirmAction(final SpellAbility sa, final forge.game.player.PlayerActionConfirmMode mode, final String message, final List<String> options,
                final forge.game.card.Card cardToShow, final java.util.Map<String, Object> params) {
            // the search above is over: they were all chosen at once, so there's nothing to confirm
            if (multi != null && multi.sa() == sa && mode == forge.game.player.PlayerActionConfirmMode.ChangeZoneGeneral) {
                multi = null;
                return true;
            }
            final SocketGuiGame gui = socketGui();
            if (gui != null && sa != null && sa.getApi() == ApiType.Explore && params != null && cardToShow != null && params.containsKey("RevealedCard")) {
                heldReveal = null;
                return !gui.place("Explore", List.of(cardToShow.getView()), List.of(
                        new SocketGuiGame.Place("Top of library", "top", 0, 1, false, null),
                        new SocketGuiGame.Place("Graveyard", "graveyard", 0, 1, false, null)), 0, null, 0).places().get(1).isEmpty();
            }
            return super.confirmAction(sa, mode, message, options, cardToShow, params);
        }

        /**
         * Modes, chosen together in one dialog. Pawprint modes (Season of Loss) each cost their {P} out of the spell's
         * budget: the dialog is sent each mode's cost and the budget, and keeps the total within it. (Forge's own
         * prompts asked one mode at a time, without the costs or what was left, so a click meant to add a second
         * mode replaced the first.)
         */
        @Override
        public List<forge.game.spellability.AbilitySub> chooseModeForAbility(final SpellAbility sa, final List<forge.game.spellability.AbilitySub> possible, final int min, final int num, final boolean allowRepeat) {
            final SocketGuiGame gui = socketGui();
            if (gui == null || possible.isEmpty() || num < 1 || (!allowRepeat && min == num && num == possible.size())) {
                return super.chooseModeForAbility(sa, possible, min, num, allowRepeat);
            }
            final List<String> texts = new ArrayList<>();
            possible.forEach(m -> texts.add(m.toUnsuppressedString()));
            int[] costs = null;
            int budget = 0;
            if (sa.hasParam("Pawprint")) {
                costs = new int[possible.size()];
                for (int i = 0; i < costs.length; i++) {
                    final forge.game.spellability.AbilitySub m = possible.get(i);
                    costs[i] = Math.max(1, forge.game.ability.AbilityUtils.calculateAmount(m.getHostCard(), m.getParamOrDefault("Pawprint", "1"), m));
                    texts.set(i, "{P}".repeat(costs[i]) + " \u2014 " + texts.get(i));
                }
                budget = forge.game.ability.AbilityUtils.calculateAmount(sa.getHostCard(), sa.getParam("Pawprint"), sa);
            }
            final int most = allowRepeat ? num : Math.min(num, possible.size());
            final int least = Math.min(min, most);
            final List<Integer> picked = new ArrayList<>(gui.modes(sa.getHostCard() == null ? null : sa.getHostCard().getView(),
                    sa.getHostCard() == null ? "Choose modes" : sa.getHostCard().getTranslatedName(), texts, least, most, allowRepeat, costs, budget));
            if (costs != null) {
                // what the dialog sent back, kept within the budget
                int spent = 0;
                final List<Integer> kept = new ArrayList<>();
                for (final int i : picked) {
                    if (spent + costs[i] <= budget) { kept.add(i); spent += costs[i]; }
                }
                picked.clear();
                picked.addAll(kept);
            }
            for (int i = 0; picked.size() < least; i = (i + 1) % possible.size()) {
                if (allowRepeat || !picked.contains(i)) {
                    picked.add(i);
                }
            }
            java.util.Collections.sort(picked);
            final List<forge.game.spellability.AbilitySub> out = new ArrayList<>();
            picked.forEach(i -> out.add(possible.get(i)));
            return out;
        }

        /** Delve: the cards to exile, in one pick. */
        @Override
        public forge.game.card.CardCollectionView chooseCardsToDelve(final int genericAmount, final CardCollection grave) {
            final SocketGuiGame gui = socketGui();
            final int most = Math.min(genericAmount, grave.size());
            if (gui == null || most == 0) {
                return super.chooseCardsToDelve(genericAmount, grave);
            }
            return pickCards(gui, "Delve: each card you exile pays for {1}", grave, most);
        }

        // ---- convoke, improvise, waterbend: which creatures or artifacts to tap -----------------------------

        /** the convoke (improvise, waterbend) prompt being shown, and whether its Auto was pressed */
        private volatile forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise convokeInput;
        private volatile boolean convokeAuto;

        /**
         * Forge's own prompt, where the player clicks what to tap, with its buttons as the bridge labels them
         * (SocketGuiGame.updateButtons): Auto while nothing is picked, Done after, and Mana only (Forge's Cancel, which
         * taps nothing and leaves the whole cost to mana; the spell isn't cancelled). Auto picks for the player
         * (autoConvoke): creatures first, the rest left to mana.
         */
        @Override
        public java.util.Map<forge.game.card.Card, forge.card.mana.ManaCostShard> chooseCardsForConvokeOrImprovise(final SpellAbility sa,
                final forge.card.mana.ManaCost manaCost, final forge.game.card.CardCollectionView untappedCards, final boolean artifacts,
                final boolean creatures, final Integer maxReduction) {
            if (socketGui() == null) {
                return super.chooseCardsForConvokeOrImprovise(sa, manaCost, untappedCards, artifacts, creatures, maxReduction);
            }
            final forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise inp =
                    new forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise(this, getPlayer(), sa, manaCost, untappedCards, artifacts, creatures, maxReduction);
            inp.setCancelAllowed(true);
            convokeAuto = false;
            convokeInput = inp;
            try {
                inp.showAndWait();
            } finally {
                convokeInput = null;
            }
            if (convokeAuto) {
                convokeAuto = false;
                return autoConvoke(manaCost, untappedCards, artifacts, maxReduction);
            }
            return inp.getConvokeMap();
        }

        /** OK pressed: on the convoke prompt with nothing picked yet, that's its Auto. */
        void noteOkPressed() {
            final forge.gamemodes.match.input.InputSelectCardsForConvokeOrImprovise inp = convokeInput;
            if (inp != null && getInputQueue().getInput() == inp && inp.getSelected().isEmpty()) {
                convokeAuto = true;
            }
        }

        /**
         * What Auto taps: as much of the cost as the creatures (artifacts) can pay, so mana is kept. Coloured symbols
         * go first, to creatures of that colour; then generic, to any. Within that, the ones it costs least to tap
         * go first (autoConvokeCost).
         */
        private java.util.Map<forge.game.card.Card, forge.card.mana.ManaCostShard> autoConvoke(final forge.card.mana.ManaCost cost,
                final forge.game.card.CardCollectionView untapped, final boolean artifacts, final Integer maxReduction) {
            final forge.game.mana.ManaCostBeingPaid left = new forge.game.mana.ManaCostBeingPaid(cost);
            final List<forge.game.card.Card> order = new ArrayList<>();
            untapped.forEach(order::add);
            final java.util.Map<forge.game.card.Card, Integer> rank = new java.util.HashMap<>();
            for (final forge.game.card.Card c : order) rank.put(c, autoConvokeCost(c));
            order.sort(java.util.Comparator.comparingInt(rank::get));
            final int limit = maxReduction != null ? maxReduction : Integer.MAX_VALUE;
            final java.util.Map<forge.game.card.Card, forge.card.mana.ManaCostShard> out = new java.util.LinkedHashMap<>();
            // convoke only: improvise and waterbend pay generic mana alone
            if (!artifacts) {
                for (final forge.game.card.Card c : order) {
                    if (out.size() >= limit || left.isPaid()) break;
                    final byte usable = (byte) (c.getColor().getColor() & left.getUnpaidColors());
                    for (final byte colour : forge.card.MagicColor.WUBRG) {
                        if ((usable & colour) == 0) continue;
                        final forge.card.mana.ManaCostShard paid = left.payManaViaConvoke(colour);
                        if (paid == null) continue;
                        if (paid == forge.card.mana.ManaCostShard.GENERIC) {
                            // generic waits for the second pass, where the cheapest creature takes it
                            left.increaseShard(paid, 1);
                            continue;
                        }
                        out.put(c, paid);
                        break;
                    }
                }
            }
            for (final forge.game.card.Card c : order) {
                if (out.size() >= limit || left.isPaid()) break;
                if (out.containsKey(c)) continue;
                final forge.card.mana.ManaCostShard paid = left.payManaViaConvoke(forge.card.mana.ManaCostShard.COLORLESS.getColorMask());
                if (paid == null) break;
                out.put(c, paid);
            }
            return out;
        }

        /**
         * How much it costs to tap this creature (or artifact) now, lowest first: one that could still attack this
         * turn (your turn, before attackers) or block (an opponent's, before blockers) is kept back, as is one with an
         * ability of its own that taps; among the rest the smallest goes first.
         */
        private int autoConvokeCost(final forge.game.card.Card c) {
            int cost = c.isCreature() ? Math.max(0, c.getNetPower()) + Math.max(0, c.getNetToughness()) : 0;
            final forge.game.phase.PhaseHandler ph = getGame().getPhaseHandler();
            final forge.game.phase.PhaseType phase = ph.getPhase();
            if (c.isCreature() && phase != null) {
                final boolean beforeAttacks = ph.isPlayerTurn(getPlayer()) && phase.isBefore(forge.game.phase.PhaseType.COMBAT_DECLARE_ATTACKERS);
                final boolean beforeBlocks = !ph.isPlayerTurn(getPlayer()) && phase.isBefore(forge.game.phase.PhaseType.COMBAT_DECLARE_BLOCKERS);
                if (beforeAttacks && forge.game.combat.CombatUtil.canAttack(c)) cost += 50;
                if (beforeBlocks && forge.game.combat.CombatUtil.canBlock(c)) cost += 50;
            }
            for (final SpellAbility a : c.getSpellAbilities()) {
                if (!a.isManaAbility() && a.getPayCosts() != null && a.getPayCosts().hasTapCost()) {
                    cost += 100;
                    break;
                }
            }
            return cost;
        }

        /**
         * Forge answers an illegal attack with "Attack declaration invalid" and asks again. Here the player is told
         * which creature or effect is in the way, and can have what's missing added; either way they're back to
         * declaring, with the attack as it stood. Creatures that must attack are marked meanwhile.
         */
        @Override
        public void declareAttackers(final Player attackingPlayer, final forge.game.combat.Combat combat) {
            final SocketGuiGame gui = socketGui();
            if (gui == null || attackingPlayer.getSharedTeam().size() > 1) { // a team's attack is checked once all have declared
                super.declareAttackers(attackingPlayer, combat);
                return;
            }
            try {
                while (true) {
                    gui.setMustAttack(AttackAdvice.mustAttack(combat));
                    super.declareAttackers(attackingPlayer, combat);
                    gui.setMustAttack(java.util.Map.of());
                    if (getGame().isGameOver() || !getPlayer().isInGame() || !attackingPlayer.isInGame()) {
                        return;
                    }
                    combat.removeAbsentCombatants();
                    if (forge.game.combat.CombatUtil.validateAttackers(combat)) {
                        return;
                    }
                    final AttackAdvice advice = AttackAdvice.of(combat);
                    final boolean fixable = !advice.fix.isEmpty();
                    final int answer = gui.showOptionDialog("That attack isn't legal\n\n" + advice.message, null, null,
                            fixable ? List.of(advice.button, "Change it myself") : List.of("Change attack"), fixable ? 1 : 0);
                    if (getGame().isGameOver() || !getPlayer().isInGame() || !attackingPlayer.isInGame()) {
                        return;
                    }
                    if (fixable && answer == 0) {
                        advice.fix.forEach((c, defender) -> {
                            combat.removeFromCombat(c);
                            combat.addAttacker(c, defender);
                        });
                    }
                }
            } finally {
                gui.setMustAttack(java.util.Map.of());
            }
        }

        @Override
        public List<forge.game.card.Card> exertAttackers(final List<forge.game.card.Card> attackers) {
            final SocketGuiGame gui = socketGui();
            return gui == null ? super.exertAttackers(attackers) : pickCards(gui, "Exert which attackers?", attackers, attackers.size());
        }

        @Override
        public List<forge.game.card.Card> enlistAttackers(final List<forge.game.card.Card> attackers) {
            final SocketGuiGame gui = socketGui();
            return gui == null ? super.enlistAttackers(attackers) : pickCards(gui, "Enlist with which attackers?", attackers, attackers.size());
        }

        private static CardCollection pickCards(final SocketGuiGame gui, final String message, final Iterable<forge.game.card.Card> cards, final int max) {
            final java.util.Map<forge.game.card.CardView, forge.game.card.Card> byView = new java.util.LinkedHashMap<>();
            cards.forEach(c -> byView.put(c.getView(), c));
            final CardCollection out = new CardCollection();
            gui.pickAmong(message, new ArrayList<>(byView.keySet()), byView.keySet(), 0, max).forEach(v -> out.add(byView.get(v)));
            return out;
        }

        /** Whether these cards are the top of the library as the player last left it (a deeper look shows something new). */
        private boolean isKept(final Iterable<forge.game.card.Card> cards) {
            final List<Integer> ids = new ArrayList<>();
            cards.forEach(c -> ids.add(c.getId()));
            return ids.size() <= keptTop.size() && keptTop.subList(0, ids.size()).equals(ids);
        }

        /** The ability or one of its later parts does this. */
        private static boolean has(final SpellAbility sa, final ApiType api) {
            for (SpellAbility s = sa; s != null; s = s.getSubAbility()) {
                if (s.getApi() == api) {
                    return true;
                }
            }
            return false;
        }

        /**
         * The next thing to resolve is a scry or surveil the player skipped, which does nothing else, and their
         * top card hasn't changed: no need to stop for it. Anything else on top of it (an opponent's response)
         * gets priority as usual.
         */
        private boolean passForSkip() {
            if (skipped.isEmpty()) {
                return false;
            }
            final forge.game.spellability.SpellAbilityStackInstance next = getGame().getStack().peek();
            if (next == null) {
                skipped.clear();
                return false;
            }
            final SpellAbility sa = next.getSpellAbility();
            return skipped.contains(next.getId()) && sa.getSubAbility() == null && !keptTop.isEmpty()
                    && isKept(getPlayer().getCardsIn(forge.game.zone.ZoneType.Library, 1));
        }

        /**
         * Boasts the table offers by asking, rather than leaving them to a click on the card: Baron Helmut Zemo's
         * (fifteen black mana symbols' worth of graveyard is easy to lose track of, and the moment passes with
         * the turn).
         */
        private static final java.util.Set<String> OFFERED_BOASTS = java.util.Set.of("Baron Helmut Zemo");
        private int boastAskedTurn = -1;
        private final java.util.Set<Integer> boastAsked = new java.util.HashSet<>();

        /**
         * A creature of yours named in {@link #OFFERED_BOASTS} attacked this turn and its boast can be activated
         * and paid for right now (with a cost like Zemo's, that checks the graveyard): asks once per creature
         * per turn whether to use it, and returns it on a yes. A yield you set wins: nothing is asked.
         */
        private SpellAbility boastOffer() {
            try {
                final Game game = getGame();
                final Player me = getPlayer();
                if (getYieldController().isYieldActive()) {
                    return null;
                }
                final int turn = game.getPhaseHandler().getTurn();
                if (turn != boastAskedTurn) {
                    boastAskedTurn = turn;
                    boastAsked.clear();
                }
                for (final forge.game.card.Card c : me.getCardsIn(forge.game.zone.ZoneType.Battlefield)) {
                    if (!OFFERED_BOASTS.contains(c.getName()) || boastAsked.contains(c.getId())
                            || c.getDamageHistory().getCreatureAttacksThisTurn() == 0) {
                        continue;
                    }
                    for (final SpellAbility sa : c.getSpellAbilities()) {
                        if (!sa.isBoast()) {
                            continue;
                        }
                        sa.setActivatingPlayer(me);
                        if (!sa.canPlay() || !forge.game.cost.CostPayment.canPayAdditionalCosts(sa.getPayCosts(), sa, false)) {
                            continue;
                        }
                        boastAsked.add(c.getId());
                        final String text = sa.getDescription().replaceFirst("^Boast\\s*[—-]\\s*", "").replaceAll("\\s*\\(Activate only[^)]*\\)", "");
                        if (getGui().showConfirmDialog(c.getName() + " attacked: use its Boast?\n\n" + text, "Boast", "Boast", "Not now", true)) {
                            return sa;
                        }
                    }
                }
            } catch (final RuntimeException ignored) {
                // mid-update: nothing offered this time
            }
            return null;
        }

        /** Sentinel in {@link #usableNow}'s answer: the scan ran out of time, so assume there is something. */
        private static final int UNFINISHED = -1;

        /**
         * Cards of yours (hand, battlefield, graveyard, command zone, exile) with something you could use now, by
         * {@link Serializer#usableNow}. Run as the AI, like Forge's own scan, so working out a cost never stops to
         * ask you anything.
         */
        private java.util.Set<Integer> usableNow() {
            final Player me = getPlayer();
            final Serializer.UsableScan[] scan = new Serializer.UsableScan[1];
            try {
                me.runWithController(() -> scan[0] = Serializer.usableNow(me, 800),
                        new forge.ai.PlayerControllerAi(getGame(), me, me.getOriginalLobbyPlayer()));
            } catch (final RuntimeException e) {
                return java.util.Set.of();
            }
            if (scan[0] == null) {
                return java.util.Set.of();
            }
            final java.util.Set<Integer> ids = new java.util.HashSet<>(scan[0].cards());
            if (scan[0].incomplete()) {
                ids.add(UNFINISHED);
            }
            return java.util.Set.copyOf(ids);
        }

        private java.util.List<Integer> exileNow() {
            try {
                return Serializer.exileReady(getPlayer());
            } catch (final RuntimeException e) {
                return java.util.List.of();
            }
        }

        /** Prepared permanents whose spell copy (in exile, cast by permission) you could cast right now. */
        private java.util.List<Integer> preparedNow() {
            final java.util.List<Integer> ids = new java.util.ArrayList<>();
            try {
                for (final forge.game.card.Card c : getPlayer().getCardsIn(forge.game.zone.ZoneType.Battlefield)) {
                    final forge.game.card.Card spell = c.isPrepared() ? c.getPreparedSpell() : null;
                    if (spell != null && Serializer.playableNow(spell, getPlayer())) {
                        ids.add(c.getId());
                    }
                }
            } catch (final RuntimeException ignored) {
                // can't tell; Forge's own scan stands
            }
            return ids;
        }

        /** Abilities whose target depends on X (Chthonian Nightmare) with a legal target for some X you could pay. */
        private java.util.List<Integer> readyXNow() {
            try {
                return Serializer.readyXAbilities(getPlayer());
            } catch (final RuntimeException ignored) {
                return java.util.List.of();
            }
        }

        /**
         * The top of your library is a card you may play right now (Bolas's Citadel, Future Sight): Forge's
         * pass-when-nothing-to-do never looks in the library, so it would pass right by it.
         */
        private int libraryTopPlayable() {
            try {
                final Player me = getPlayer();
                final forge.game.zone.PlayerZone lib = me.getZone(forge.game.zone.ZoneType.Library);
                if (lib == null || lib.isEmpty()) {
                    return -1;
                }
                final forge.game.card.Card top = lib.get(0);
                return top.getView().canBeShownTo(me.getView()) && Serializer.playableNow(top, me) ? top.getId() : -1;
            } catch (final RuntimeException ignored) {
                return -1;
            }
        }

        /** Your main phase, nothing on the stack, and a mana ability you could use that sacrifices another permanent. */
        private boolean sacrificeOutletReady() {
            try {
                final Game game = getGame();
                final Player me = getPlayer();
                if (!game.getPhaseHandler().isPlayerTurn(me) || !game.getPhaseHandler().getPhase().isMain() || !game.getStack().isEmpty()) {
                    return false;
                }
                for (final forge.game.card.Card c : me.getCardsIn(forge.game.zone.ZoneType.Battlefield)) {
                    for (final SpellAbility ma : c.getManaAbilities()) {
                        if (ma.getPayCosts() == null) {
                            continue;
                        }
                        boolean sacrificesOther = false;
                        for (final forge.game.cost.CostPart part : ma.getPayCosts().getCostParts()) {
                            if (part instanceof forge.game.cost.CostSacrifice && !part.payCostFromSource()) {
                                sacrificesOther = true;
                            }
                        }
                        if (!sacrificesOther) {
                            continue;
                        }
                        ma.setActivatingPlayer(me);
                        if (ma.canPlay() && forge.game.cost.CostPayment.canPayAdditionalCosts(ma.getPayCosts(), ma, false)) {
                            return true;
                        }
                    }
                }
            } catch (final RuntimeException ignored) {
                // mid-update; fall back to Forge's own judgement
            }
            return false;
        }

        /**
         * Forge starts an ability without checking that every cost can be paid, and pays costs one at a time;
         * when a later one turns out impossible, its rollback doesn't undo them all. Chthonian Nightmare with no
         * creature to sacrifice went back to your hand and did nothing. So a cost that can't be paid (other than
         * mana, which the payment prompt handles, and amounts that depend on X, not chosen yet) stops the
         * ability before it starts, and the player is told which cost.
         */
        @Override
        public boolean playChosenSpellAbility(final SpellAbility chosenSa) {
            final String blocked = unpayableCost(chosenSa);
            if (blocked != null) {
                final String name = chosenSa.getHostCard() == null ? "That" : chosenSa.getHostCard().getName();
                if (getGui() instanceof SocketGuiGame gui) {
                    gui.tell(name + ": can't pay \"" + blocked + "\" right now.");
                }
                return false;
            }
            // a card forbidding it (Rule of Law, Silence, Gaddock Teeg): Forge only finds out once the spell is on its
            // way to the stack and quietly puts it back, so the player is told what stops it before it starts
            final String forbidden = chosenSa == null ? null : whyNot(chosenSa, false);
            if (forbidden != null) {
                if (getGui() instanceof SocketGuiGame gui) gui.tell(forbidden);
                return false;
            }
            // a click offers abilities that aren't legal right now too (Forge's own interfaces grey them out), and
            // nothing after this checks their conditions: Temple of the False God made mana with one land
            if (chosenSa != null && !chosenSa.canPlay(true)) {
                final String name = chosenSa.getHostCard() == null ? "That" : chosenSa.getHostCard().getName();
                if (getGui() instanceof SocketGuiGame gui) {
                    final String why = whyNot(chosenSa, true);
                    gui.tell(why != null ? why : name + ": can't do that right now.");
                }
                return false;
            }
            final forge.game.card.Card twin = legendTwin(chosenSa);
            if (twin != null && getGui() instanceof SocketGuiGame gui && gui.option("warnings", true)
                    && !gui.confirm(twin.getView(), "You already control " + twin.getName() + ". The legend rule lets you keep only one of them.",
                            false, List.of("Play it anyway", "Cancel"))) {
                return false;
            }
            final String nothing = nothingToChoose(chosenSa);
            if (nothing != null && getGui() instanceof SocketGuiGame gui) {
                final forge.game.card.Card host = chosenSa.getHostCard();
                final String name = host == null ? "That" : host.getName();
                final boolean go = gui.confirm(host == null ? null : host.getView(),
                        name + ": there's no " + nothing + " to choose yet, so it would do nothing right now.",
                        false, List.of("Activate anyway", "Cancel"));
                if (!go) {
                    return false;
                }
            }
            return super.playChosenSpellAbility(chosenSa);
        }

        /**
         * Why a spell can't be cast or an ability activated right now, for the player: a card on the table
         * forbidding it (Rule of Law, Silence's effect, Pithing Needle), named with whose it is and its rule, or
         * (with timing) the spell's timing. Null when it's something else (Forge's own conditions), left to the
         * plain message. The same cards Forge asks when casting: everything on the table and the spell itself.
         */
        private String whyNot(final SpellAbility sa, final boolean timing) {
            try {
                final forge.game.card.Card host = sa.getHostCard();
                final Player me = getPlayer();
                if (host == null || me == null) return null;
                final Game game = me.getGame();
                final boolean spell = sa.isSpell();
                final forge.game.staticability.StaticAbilityMode mode = spell
                        ? forge.game.staticability.StaticAbilityMode.CantBeCast : forge.game.staticability.StaticAbilityMode.CantBeActivated;
                // Forge asks once the spell is on the stack, knowing where it was cast from; here it's still where it
                // was, so ask about a copy that says so. Without that, "can't cast spells from anywhere other than
                // their hands" (Avatar's Wrath, Drannith Magistrate) stopped every spell, those in hand too
                forge.game.card.Card asked = host;
                if (spell) {
                    asked = forge.game.card.CardCopyService.getLKICopy(host);
                    asked.setLKICMC(-1);
                    asked.setLastKnownZone(game.getStackZone());
                    asked.setCastFrom(host.getZone());
                    asked.setCastSA(sa);
                }
                final CardCollection sources = new CardCollection(game.getCardsIn(forge.game.zone.ZoneType.STATIC_ABILITIES_SOURCE_ZONES));
                if (spell) sources.add(host);
                for (final forge.game.card.Card ca : sources) {
                    for (final forge.game.staticability.StaticAbility st : ca.getStaticAbilities()) {
                        if (!st.checkConditions(mode)) continue;
                        final boolean stops = spell
                                ? forge.game.staticability.StaticAbilityCantBeCast.applyCantBeCastAbility(st, sa, asked, me)
                                : forge.game.staticability.StaticAbilityCantBeCast.applyCantBeActivatedAbility(st, sa, host, me);
                        if (!stops) continue;
                        // an effect (Silence) speaks for the card that made it
                        final forge.game.card.Card from = ca.isImmutable() && ca.getEffectSource() != null ? ca.getEffectSource() : ca;
                        final Player whose = ca.getController();
                        final String owner = whose == null ? "" : whose.equals(me) ? "your " : whose.getName() + "'s ";
                        final String rule = st.toString();
                        return "Can't " + (spell ? "cast " : "activate ") + host.getName() + ": " + owner + from.getName()
                                + (rule == null || rule.isBlank() ? " won't allow it." : " says \u201c" + rule + "\u201d");
                    }
                }
                if (timing && spell && !sa.canCastTiming(host, me)) {
                    return "Can't cast " + host.getName() + " now: it can only be cast in your main phase while the stack is empty.";
                }
            } catch (final RuntimeException ignored) {
                // mid-update: the plain message stands
            }
            return null;
        }

        /** The legendary permanent of yours that playing this would put you over the legend rule with, or null. */
        private forge.game.card.Card legendTwin(final SpellAbility sa) {
            try {
                final forge.game.card.Card c = sa == null ? null : sa.getHostCard();
                if (c == null || !(sa.isSpell() || sa.isLandAbility()) || !c.isPermanent() || !c.getType().isLegendary() || c.isInPlay() || c.ignoreLegendRule()) {
                    return null;
                }
                for (final forge.game.card.Card mine : getPlayer().getCardsIn(forge.game.zone.ZoneType.Battlefield)) {
                    if (mine.getName().equals(c.getName()) && mine.getType().isLegendary() && !mine.ignoreLegendRule()) {
                        return mine;
                    }
                }
            } catch (final RuntimeException ignored) {
                // can't tell; no warning
            }
            return null;
        }

        /**
         * An ability that opens by choosing a card from a filter (Forcefield: "an unblocked creature of your
         * choice") does nothing when nothing fits, yet Forge takes the payment and resolves it silently.
         * Activated during declare attackers, before any creature is unblocked, Forcefield was a wasted {1}.
         * Returns what it would choose ("unblocked creature") when nothing fits right now, else null.
         */
        private String nothingToChoose(final SpellAbility sa) {
            try {
                if (sa == null || sa.getApi() != forge.game.ability.ApiType.ChooseCard || !sa.hasParam("Choices")
                        || sa.hasParam("DefinedCards") || sa.hasParam("AllCards") || sa.hasParam("IncludeSpellsOnStack")
                        || sa.hasParam("Defined") || sa.usesTargeting()) {
                    return null;
                }
                final Player me = getPlayer();
                final forge.game.card.Card host = sa.getHostCard();
                sa.setActivatingPlayer(me);
                final List<forge.game.zone.ZoneType> zones = sa.hasParam("ChoiceZone")
                        ? forge.game.zone.ZoneType.listValueOf(sa.getParam("ChoiceZone"))
                        : List.of(forge.game.zone.ZoneType.Battlefield);
                forge.game.card.CardCollectionView choices = forge.game.card.CardLists.getValidCards(
                        me.getGame().getCardsIn(zones), sa.getParam("Choices"), me, host, sa);
                if ("Chooser".equals(sa.getParam("ControlledByPlayer"))) {
                    choices = forge.game.card.CardLists.filterControlledBy(choices, me);
                } else if (sa.hasParam("ControlledByPlayer")) {
                    return null; // depends on another player; don't guess
                }
                return choices.isEmpty() ? describeChoices(sa) : null;
            } catch (final RuntimeException ignored) {
                return null; // can't tell; let Forge decide
            }
        }

        /** "Creature.unblocked" → "unblocked creature"; ChoiceDesc when the script has one. */
        private static String describeChoices(final SpellAbility sa) {
            if (sa.hasParam("ChoiceDesc")) {
                return sa.getParam("ChoiceDesc");
            }
            final String choices = sa.getParam("Choices");
            if (choices.matches("[A-Za-z]+(\\.[A-Za-z]+(\\+[A-Za-z]+)*)?")) {
                final String[] parts = choices.split("\\.", 2);
                final String type = parts[0].equals("Card") ? "card" : parts[0].toLowerCase();
                if (parts.length == 1) {
                    return type;
                }
                final List<String> props = new ArrayList<>();
                String after = "";
                for (final String p : parts[1].split("\\+")) {
                    switch (p) {
                        case "YouCtrl" -> after = " you control";
                        case "OppCtrl" -> after = " an opponent controls";
                        case "YouOwn" -> after = " you own";
                        default -> props.add(p.replaceAll("([a-z])([A-Z])", "$1 $2").toLowerCase());
                    }
                }
                return (props.isEmpty() ? "" : String.join(" ", props) + " ") + type + after;
            }
            return "eligible card";
        }

        /** Two piles shown as two piles, each chosen with its own button (see SocketGuiGame.choosePile). */
        @Override
        public boolean chooseCardsPile(final SpellAbility sa, final forge.game.card.CardCollectionView pile1,
                                       final forge.game.card.CardCollectionView pile2, final String faceDown) {
            if (!(getGui() instanceof SocketGuiGame gui)) {
                return super.chooseCardsPile(sa, pile1, pile2, faceDown);
            }
            // as Forge's: FaceDown "One" hides pile 1, "True" hides both
            final boolean show1 = "False".equals(faceDown);
            final boolean show2 = !"True".equals(faceDown);
            if (show1) tempShowCards(pile1);
            if (show2) tempShowCards(pile2);
            try {
                return gui.choosePile("Choose a pile",
                        new ArrayList<>(forge.game.card.CardView.getCollection(pile1)),
                        new ArrayList<>(forge.game.card.CardView.getCollection(pile2)), show1, show2);
            } finally {
                endTempShowCards();
            }
        }

        /** The first non-mana cost of this ability that can't be paid now, or null. */
        private String unpayableCost(final SpellAbility sa) {
            try {
                if (sa == null || sa.getPayCosts() == null) {
                    return null;
                }
                sa.setActivatingPlayer(getPlayer());
                for (final forge.game.cost.CostPart part : sa.getPayCosts().getCostParts()) {
                    if (part instanceof forge.game.cost.CostPartMana) {
                        continue;
                    }
                    final String amount = part.getAmount();
                    if (amount != null && amount.contains("X")) {
                        continue;
                    }
                    if (!part.canPay(sa, getPlayer(), false)) {
                        return part.toString();
                    }
                }
            } catch (final RuntimeException ignored) {
                // can't tell; let Forge decide
            }
            return null;
        }

        @Override
        public void orderAndPlaySimultaneousSa(final List<SpellAbility> activePlayerSAs) {
            // targets are chosen as each trigger goes on the stack; note which ones need one
            final List<SpellAbility> targeted = new ArrayList<>();
            for (final SpellAbility sa : activePlayerSAs) {
                if (sa.isTrigger() && !sa.isCopied() && sa.usesTargeting()) {
                    targeted.add(sa);
                }
            }
            super.orderAndPlaySimultaneousSa(activePlayerSAs);
            for (final SpellAbility sa : targeted) {
                try {
                    if (getGame().getStack().getInstanceMatchingSpellAbilityID(sa) != null || !lacksTargets(sa)) {
                        continue;
                    }
                    final String name = sa.getHostCard() == null ? "A" : sa.getHostCard().getName() + "'s";
                    if (getGui() instanceof SocketGuiGame gui) {
                        gui.tell(name + " trigger had no legal target, so it didn't go on the stack.");
                    }
                } catch (final RuntimeException ignored) {
                    // the game moved on; nothing worth reporting
                }
            }
        }

        /** Too few legal targets for this ability right now. */
        private static boolean lacksTargets(final SpellAbility sa) {
            final TargetRestrictions tgt = sa.getTargetRestrictions();
            if (tgt == null) {
                return false;
            }
            return tgt.getAllCandidates(sa).size() < tgt.getMinTargets(sa.getHostCard(), sa);
        }
    }
}
