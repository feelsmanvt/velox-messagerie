package org.zouplin.minecraft;

import java.io.File;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.plugin.java.JavaPlugin;

/** Relie ce serveur à Zouplin : état, joueurs, chat, carte et console. Toute action venue de Zouplin passe par `request`. */
@SuppressWarnings("deprecation") // ces méthodes existent sur Spigot, Paper et Purpur, de la 1.16 à aujourd'hui
public final class ZouplinPlugin extends JavaPlugin implements Listener {
    private static final Pattern NAME = Pattern.compile("\\.?[A-Za-z0-9_]{1,16}");
    private static final Pattern CODE = Pattern.compile("[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}");
    private final Map<UUID, Long> since = new HashMap<>();
    private final Map<UUID, Long> asked = new HashMap<>();
    private final Set<UUID> hidden = new HashSet<>();
    private final ConsoleTap tap = new ConsoleTap();
    private final long started = System.currentTimeMillis();
    private File file;
    private YamlConfiguration data;
    private Link link;
    private MapDrawer map;
    private boolean console;
    private long lastTick;
    private double tps = 20;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        file = new File(getDataFolder(), "lien.yml");
        data = YamlConfiguration.loadConfiguration(file);
        for (String s : data.getStringList("caches")) hidden.add(UUID.fromString(s));
        console = getConfig().getBoolean("console", true) && tap.open();
        try {
            link = new Link(getConfig().getString("adresse", "https://chat.velox-panel.org"), m -> later(0, () -> receive(m)));
        } catch (IllegalArgumentException e) {
            getLogger().severe(e.getMessage());
            getServer().getPluginManager().disablePlugin(this);
            return;
        }
        if (getConfig().getBoolean("carte", true)) map = new MapDrawer(this);
        for (Player p : getServer().getOnlinePlayers()) since.put(p.getUniqueId(), System.currentTimeMillis());
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getScheduler().runTaskTimer(this, this::pulse, 20, 20);
        getServer().getScheduler().runTaskTimer(this, this::state, 60, 100);
        if (map != null) getServer().getScheduler().runTaskTimer(this, () -> { if (link.ready()) map.tick(); }, 100, 40);
        String token = data.getString("jeton");
        if (token != null) link.start(hello(token));
        else getLogger().info("Pas encore relié : demandez un code dans Zouplin, puis tapez ici « zouplin lier CODE ».");
    }

    @Override
    public void onDisable() {
        tap.close();
        if (link != null) link.close();
    }

    Link link() {
        return link;
    }

    void later(long ticks, Runnable r) {
        if (isEnabled()) getServer().getScheduler().runTaskLater(this, r, ticks);
    }

    void async(Runnable r) {
        if (isEnabled()) getServer().getScheduler().runTaskAsynchronously(this, r);
    }

    private Map<String, Object> hello(String token) {
        return about(Json.obj("op", "HELLO", "token", token));
    }

    private Map<String, Object> about(Map<String, Object> m) {
        m.put("software", getServer().getName() + " " + getServer().getBukkitVersion().split("-")[0]);
        m.put("version", getDescription().getVersion());
        m.put("console", console);
        return m;
    }

    private void save() {
        data.set("caches", hidden.stream().map(UUID::toString).toList());
        try {
            data.options().header("Ce fichier contient le jeton secret du lien avec Zouplin : ne le partagez pas.");
            data.save(file);
            // Lisible seulement par le compte qui fait tourner le serveur, quand le système le permet.
            file.setReadable(false, false);
            file.setReadable(true, true);
        } catch (IOException e) {
            getLogger().warning("Impossible d'écrire lien.yml : " + e.getMessage());
        }
    }

    // ---------------------------------------------------------------- Commande /zouplin

    @Override
    public boolean onCommand(CommandSender who, Command c, String label, String[] a) {
        String sub = a.length == 0 ? "" : a[0].toLowerCase();
        boolean admin = who.hasPermission("zouplin.admin");
        switch (sub) {
            case "compte" -> {
                if (!(who instanceof Player p)) return say(who, "Cette commande se tape dans le jeu.");
                if (!link.ready()) return say(who, "Ce serveur n'est pas relié à Zouplin pour le moment.");
                long now = System.currentTimeMillis();
                if (now - asked.getOrDefault(p.getUniqueId(), 0L) < 10_000) return say(who, "Attendez quelques secondes avant un nouveau code.");
                asked.put(p.getUniqueId(), now);
                link.send(Json.obj("op", "CODE", "uuid", p.getUniqueId().toString(), "name", p.getName()));
            }
            case "cacher" -> {
                if (!(who instanceof Player p)) return say(who, "Cette commande se tape dans le jeu.");
                boolean now = !hidden.remove(p.getUniqueId());
                if (now) hidden.add(p.getUniqueId());
                save();
                say(who, now ? "Votre position n'est plus montrée sur la carte Zouplin." : "Votre position est de nouveau montrée sur la carte Zouplin.");
            }
            case "lier" -> {
                if (!admin) return say(who, "Il faut gérer ce serveur pour le relier.");
                if (data.getString("jeton") != null) return say(who, "Ce serveur est déjà relié. Pour changer, tapez d'abord « zouplin couper ».");
                if (a.length < 2 || !CODE.matcher(a[1]).matches()) return say(who, "Tapez : zouplin lier CODE (le code est affiché dans Zouplin).");
                say(who, "Connexion à Zouplin…");
                link.start(about(Json.obj("op", "LINK", "code", a[1])));
            }
            case "couper" -> {
                if (!admin) return say(who, "Il faut gérer ce serveur pour couper le lien.");
                forget();
                say(who, "Lien coupé. Coupez-le aussi dans Zouplin pour retirer le panneau.");
            }
            case "etat", "état" -> say(who, data.getString("jeton") == null ? "Pas encore relié à Zouplin." : link.ready() ? "Relié à Zouplin, connexion active." : "Relié à Zouplin, connexion en cours…");
            default -> say(who, "/zouplin compte : relier votre compte · /zouplin cacher : se cacher de la carte" + (admin ? " · zouplin lier CODE · zouplin etat · zouplin couper" : ""));
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender who, Command c, String label, String[] a) {
        if (a.length != 1) return List.of();
        List<String> l = new ArrayList<>(List.of("compte", "cacher"));
        if (who.hasPermission("zouplin.admin")) l.addAll(List.of("lier", "etat", "couper"));
        l.removeIf(x -> !x.startsWith(a[0].toLowerCase()));
        return l;
    }

    private boolean say(CommandSender who, String text) {
        who.sendMessage("§a[Zouplin]§r " + text);
        return true;
    }

    private void forget() {
        data.set("jeton", null);
        save();
        link.start(null);
    }

    // ---------------------------------------------------------------- Zouplin vers le jeu

    private static String text(Object o) {
        return o == null ? "" : String.valueOf(o).replace('§', ' ').replaceAll("\\p{Cntrl}", " ");
    }

    private void receive(Map<String, Object> m) {
        switch (text(m.get("op"))) {
            case "LINKED" -> {
                data.set("jeton", m.get("token"));
                save();
                link.nextTime(hello(String.valueOf(m.get("token"))));
                getLogger().info("Relié au serveur Zouplin « " + text(m.get("server")) + " ».");
                if (map != null) map.sendAll();
                state();
            }
            case "READY" -> {
                getLogger().info("Connecté à Zouplin (« " + text(m.get("server")) + " »).");
                if (!getDescription().getVersion().equals(m.get("latest"))) getLogger().info("Une nouvelle version du plugin existe (" + text(m.get("latest")) + ") : téléchargez-la dans le panneau Minecraft de Zouplin.");
                if (map != null) map.sendAll();
                state();
            }
            case "UNLINKED" -> {
                getLogger().warning(text(m.get("message")));
                forget();
            }
            case "ERROR" -> {
                getLogger().warning("Zouplin : " + text(m.get("message")));
                // Un code refusé ne sera pas meilleur la prochaine fois.
                if (data.getString("jeton") == null) link.start(null);
            }
            case "SAY" -> getServer().broadcastMessage("§a[Zouplin]§r " + text(m.get("name")) + " : " + text(m.get("text")));
            case "CODE" -> {
                Player p = player(m.get("uuid"));
                if (p != null) say(p, "Votre code : §l" + text(m.get("code")) + "§r. Dans Zouplin, ouvrez le panneau Minecraft, « Mon compte », et recopiez-le. Il dure 10 minutes : ne le donnez à personne.");
            }
            case "REQ" -> answer(m);
            default -> { }
        }
    }

    private void answer(Map<String, Object> m) {
        Map<String, Object> res = Json.obj("op", "RES", "id", m.get("id") instanceof Double d ? d.longValue() : 0);
        try {
            res.put("data", request(text(m.get("kind")), m));
            res.put("ok", true);
        } catch (IllegalArgumentException | IllegalStateException e) {
            res.put("ok", false);
            res.put("error", e.getMessage());
        } catch (RuntimeException e) {
            getLogger().warning("Demande de Zouplin impossible : " + e);
            res.put("ok", false);
            res.put("error", "erreur du plugin");
        }
        link.send(res);
    }

    private Object request(String kind, Map<String, Object> m) {
        String name = text(m.get("name")), by = text(m.get("by")), text = text(m.get("text"));
        boolean named = Set.of("kick", "ban", "unban", "message", "whitelist_add", "whitelist_remove").contains(kind);
        // Le pseudo part dans une commande : rien d'autre qu'un pseudo ne doit y entrer.
        if (named && !NAME.matcher(name).matches()) throw new IllegalArgumentException("pseudo invalide");
        switch (kind) {
            case "whitelist" -> {
                return Json.obj("on", getServer().hasWhitelist(), "names", names(getServer().getWhitelistedPlayers()));
            }
            case "bans" -> {
                return Json.obj("names", names(getServer().getBannedPlayers()));
            }
            case "inventory" -> {
                Player p = player(m.get("uuid"));
                if (p == null) throw new IllegalStateException("cette personne n'est plus en jeu");
                return Json.obj("items", items(p));
            }
            case "kick" -> {
                Player p = getServer().getPlayerExact(name);
                if (p == null) throw new IllegalStateException("cette personne n'est plus en jeu");
                p.kickPlayer(text.isBlank() ? "Expulsion par l'équipe du serveur" : text);
                getLogger().info(name + " : expulsion demandée par " + by + " depuis Zouplin");
            }
            case "ban" -> run("minecraft:ban " + name + " " + (text.isBlank() ? "Bannissement par l'équipe du serveur" : text));
            case "unban" -> run("minecraft:pardon " + name);
            case "message" -> {
                Player p = getServer().getPlayerExact(name);
                if (p == null) throw new IllegalStateException("cette personne n'est plus en jeu");
                say(p, "Message de " + by + " : " + text);
            }
            case "whitelist_add" -> run("minecraft:whitelist add " + name);
            case "whitelist_remove" -> run("minecraft:whitelist remove " + name);
            case "whitelist_on" -> getServer().setWhitelist(true);
            case "whitelist_off" -> getServer().setWhitelist(false);
            case "command" -> {
                if (!console) throw new IllegalStateException("la console est bloquée dans config.yml");
                String cmd = text(m.get("command"));
                if (!run(cmd)) throw new IllegalArgumentException("commande inconnue");
            }
            // La réponse part d'abord : le serveur s'éteint juste après.
            case "stop" -> {
                if (!console) throw new IllegalStateException("la console est bloquée dans config.yml");
                later(20, () -> getServer().shutdown());
            }
            case "restart" -> {
                if (!console) throw new IllegalStateException("la console est bloquée dans config.yml");
                later(20, () -> run("restart"));
            }
            default -> throw new IllegalArgumentException("demande inconnue : mettez le plugin à jour");
        }
        return null;
    }

    private boolean run(String command) {
        return getServer().dispatchCommand(getServer().getConsoleSender(), command);
    }

    private static List<String> names(Set<OfflinePlayer> l) {
        return l.stream().map(OfflinePlayer::getName).filter(n -> n != null).sorted(String.CASE_INSENSITIVE_ORDER).limit(1000).toList();
    }

    private Player player(Object uuid) {
        try {
            return getServer().getPlayer(UUID.fromString(String.valueOf(uuid)));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static List<Object> items(Player p) {
        List<Object> out = new ArrayList<>();
        ItemStack[] all = p.getInventory().getContents();
        for (int i = 0; i < Math.min(all.length, 41); i++) {
            ItemStack s = all[i];
            if (s == null || s.getType().isAir()) continue;
            Map<String, Object> o = Json.obj("slot", i, "id", s.getType().name().toLowerCase(), "count", s.getAmount());
            if (s.hasItemMeta()) {
                if (s.getItemMeta().hasDisplayName()) o.put("name", s.getItemMeta().getDisplayName());
                if (s.getItemMeta() instanceof Damageable d && d.hasDamage() && s.getType().getMaxDurability() > 0) o.put("wear", 1 - (double) d.getDamage() / s.getType().getMaxDurability());
                if (s.getItemMeta().hasEnchants()) o.put("magic", true);
            }
            out.add(o);
        }
        return out;
    }

    // ---------------------------------------------------------------- Jeu vers Zouplin

    private static boolean vanished(Player p) {
        for (MetadataValue v : p.getMetadata("vanished")) if (v.asBoolean()) return true;
        return false;
    }

    boolean hidden(Player p) {
        return vanished(p) || hidden.contains(p.getUniqueId());
    }

    boolean hiddenWorld(World w) {
        return getConfig().getStringList("mondes-caches").contains(w.getName());
    }

    boolean hiddenWorld(String id) {
        for (String w : getConfig().getStringList("mondes-caches")) if (w.replaceAll("[^A-Za-z0-9_.-]", "_").equals(id)) return true;
        return false;
    }

    /** Chaque seconde : vitesse du jeu et lignes de console. */
    private void pulse() {
        long now = System.nanoTime();
        if (lastTick != 0) tps = tps * 0.95 + Math.min(20, 20e9 / (now - lastTick)) * 0.05;
        lastTick = now;
        if (console && link.ready()) {
            List<Map<String, Object>> l = tap.take();
            if (!l.isEmpty()) link.send(Json.obj("op", "LOG", "lines", l));
        }
    }

    private static String env(World w) {
        return switch (w.getEnvironment()) {
            case NETHER -> "nether";
            case THE_END -> "end";
            default -> "normal";
        };
    }

    private void state() {
        if (!link.ready()) return;
        long now = System.currentTimeMillis();
        boolean places = getConfig().getBoolean("positions", true);
        List<Object> players = new ArrayList<>(), worlds = new ArrayList<>();
        for (Player p : getServer().getOnlinePlayers()) {
            if (vanished(p)) continue;
            World w = p.getWorld();
            boolean secret = hiddenWorld(w);
            Map<String, Object> o = Json.obj("uuid", p.getUniqueId().toString(), "name", p.getName(), "env", env(w), "hp", p.getHealth(), "food", p.getFoodLevel(),
                "since", (now - since.getOrDefault(p.getUniqueId(), now)) / 1000, "skin", skin(p));
            if (!secret) o.put("world", MapDrawer.id(w));
            if (places && !secret && !hidden(p)) {
                o.put("x", p.getLocation().getBlockX());
                o.put("z", p.getLocation().getBlockZ());
            }
            players.add(o);
        }
        for (World w : getServer().getWorlds()) if (map != null && !hiddenWorld(w)) worlds.add(Json.obj("id", MapDrawer.id(w), "env", env(w)));
        World main = getServer().getWorlds().get(0);
        Runtime r = Runtime.getRuntime();
        double cpu = -1;
        if (ManagementFactory.getOperatingSystemMXBean() instanceof com.sun.management.OperatingSystemMXBean os) cpu = os.getProcessCpuLoad() * 100;
        link.send(Json.obj("op", "STATE", "players", players, "worlds", worlds, "max", getServer().getMaxPlayers(), "tps", tps,
            "mem", (r.totalMemory() - r.freeMemory()) >> 20, "mem_max", r.maxMemory() >> 20, "cpu", cpu < 0 ? null : cpu,
            "day", main.getFullTime() / 24000 + 1, "time", main.getTime(), "uptime", (now - started) / 1000,
            "weather", main.isThundering() ? "thunder" : main.hasStorm() ? "rain" : "clear", "difficulty", main.getDifficulty().name().toLowerCase(),
            "mode", getServer().getDefaultGameMode().name().toLowerCase(), "whitelist", getServer().hasWhitelist()));
    }

    /** Adresse du skin chez Mojang (1.18 et plus) ; sans elle, Zouplin montre une tête simple. */
    private static String skin(Player p) {
        try {
            Object profile = Player.class.getMethod("getPlayerProfile").invoke(p);
            Object textures = Class.forName("org.bukkit.profile.PlayerProfile").getMethod("getTextures").invoke(profile);
            Object url = Class.forName("org.bukkit.profile.PlayerTextures").getMethod("getSkin").invoke(textures);
            return url == null ? null : url.toString();
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
    }

    private void event(String kind, Player p, String text) {
        if (vanished(p)) return;
        link.send(Json.obj("op", "EVENT", "kind", kind, "uuid", p.getUniqueId().toString(), "name", p.getName(), "text", text));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void join(PlayerJoinEvent e) {
        since.put(e.getPlayer().getUniqueId(), System.currentTimeMillis());
        event("join", e.getPlayer(), null);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void quit(PlayerQuitEvent e) {
        event("leave", e.getPlayer(), null);
        since.remove(e.getPlayer().getUniqueId());
        asked.remove(e.getPlayer().getUniqueId());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void chat(AsyncPlayerChatEvent e) {
        Player p = e.getPlayer();
        // Un message réservé à quelques personnes (équipe, groupe) ne sort pas du jeu.
        if (e.getRecipients().size() < getServer().getOnlinePlayers().size()) return;
        link.send(Json.obj("op", "CHAT", "uuid", p.getUniqueId().toString(), "name", p.getName(), "text", e.getMessage()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void death(PlayerDeathEvent e) {
        String m = e.getDeathMessage(), n = e.getEntity().getName();
        if (m == null || m.isBlank()) return;
        event("death", e.getEntity(), m.startsWith(n) ? m.substring(n.length()).trim() : m);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void advancement(PlayerAdvancementDoneEvent e) {
        String key = e.getAdvancement().getKey().getKey();
        if (key.startsWith("recipes/") || key.endsWith("/root")) return;
        String title = title(e.getAdvancement());
        if (title != null) event("advancement", e.getPlayer(), title);
    }

    /** Titre affiché du succès. `null` : succès caché, à ne pas annoncer. */
    private static String title(Object advancement) {
        try {
            Object display = Class.forName("org.bukkit.advancement.Advancement").getMethod("getDisplay").invoke(advancement);
            if (display == null) return null;
            Object t;
            try {
                t = Class.forName("io.papermc.paper.advancement.AdvancementDisplay").getMethod("title").invoke(display);
                if (!(boolean) Class.forName("io.papermc.paper.advancement.AdvancementDisplay").getMethod("doesAnnounceToChat").invoke(display)) return null;
                Class<?> plain = Class.forName("net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer");
                return (String) plain.getMethod("serialize", Class.forName("net.kyori.adventure.text.Component")).invoke(plain.getMethod("plainText").invoke(null), t);
            } catch (ClassNotFoundException spigot) {
                return String.valueOf(Class.forName("org.bukkit.advancement.AdvancementDisplay").getMethod("getTitle").invoke(display));
            }
        } catch (ReflectiveOperationException | RuntimeException e) {
            // Serveur ancien : le nom technique, rendu lisible.
            String k = String.valueOf(((org.bukkit.advancement.Advancement) advancement).getKey().getKey());
            return k.substring(k.lastIndexOf('/') + 1).replace('_', ' ');
        }
    }
}
