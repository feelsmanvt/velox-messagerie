package org.zouplin.minecraft;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.imageio.ImageIO;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.entity.Player;

/**
 * Carte vue du dessus, par zones de 128 × 128 blocs autour des joueurs. Seuls les morceaux de monde déjà chargés sont lus :
 * le plugin n'en charge ni n'en crée jamais. La lecture se fait dans le jeu (4 morceaux à la fois), le dessin à côté.
 */
final class MapDrawer {
    private static final int SIZE = 128;
    private final ZouplinPlugin plugin;
    private final File dir;
    private final ArrayDeque<String> todo = new ArrayDeque<>();
    private final Map<String, Long> done = new HashMap<>();
    private final Map<String, Integer> sent = new HashMap<>();
    private final ArrayDeque<File> old = new ArrayDeque<>();
    private final EnumMap<Material, Integer> colors = new EnumMap<>(Material.class);
    private boolean busy;

    MapDrawer(ZouplinPlugin plugin) {
        this.plugin = plugin;
        this.dir = new File(plugin.getDataFolder(), "carte");
    }

    /** Nouveau lien : Zouplin n'a encore aucune image, on renvoie peu à peu celles du disque. */
    void sendAll() {
        sent.clear();
        old.clear();
        File[] f = dir.listFiles((d, n) -> n.endsWith(".png"));
        if (f != null) old.addAll(Arrays.asList(f).subList(0, Math.min(f.length, 1500)));
    }

    static String id(World w) {
        return w.getName().replaceAll("[^A-Za-z0-9_.-]", "_");
    }

    /** Toutes les 2 secondes, dans le fil du jeu. */
    void tick() {
        if (busy) return;
        long now = System.currentTimeMillis();
        if (todo.isEmpty()) {
            Set<String> want = new HashSet<>();
            for (Player p : plugin.getServer().getOnlinePlayers()) {
                if (plugin.hidden(p) || plugin.hiddenWorld(p.getWorld())) continue;
                int x = Math.floorDiv(p.getLocation().getBlockX(), SIZE), z = Math.floorDiv(p.getLocation().getBlockZ(), SIZE);
                for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) want.add(p.getWorld().getName() + "\n" + (x + a) + "\n" + (z + b));
            }
            // Une même zone est relue au plus toutes les 2 minutes.
            want.removeIf(k -> now - done.getOrDefault(k, 0L) < 120_000);
            todo.addAll(want);
            if (done.size() > 5000) done.clear();
        }
        String key = todo.poll();
        if (key == null) {
            File f = old.poll();
            if (f != null) plugin.async(() -> resend(f));
            return;
        }
        done.put(key, now);
        String[] k = key.split("\n");
        World w = plugin.getServer().getWorld(k[0]);
        if (w == null) return;
        int tx = Integer.parseInt(k[1]), tz = Integer.parseInt(k[2]);
        List<int[]> chunks = new ArrayList<>();
        for (int a = 0; a < 8; a++) for (int b = 0; b < 8; b++) if (w.isChunkLoaded(tx * 8 + a, tz * 8 + b)) chunks.add(new int[] { tx * 8 + a, tz * 8 + b });
        if (chunks.isEmpty()) return;
        busy = true;
        read(w, tx, tz, chunks, 0, new ArrayList<>());
    }

    private void read(World w, int tx, int tz, List<int[]> chunks, int from, List<ChunkSnapshot> got) {
        try {
            for (int i = from; i < Math.min(from + 4, chunks.size()); i++) {
                int[] c = chunks.get(i);
                if (!w.isChunkLoaded(c[0], c[1])) continue;
                Chunk ch = w.getChunkAt(c[0], c[1]);
                got.add(ch.getChunkSnapshot(true, false, false));
            }
        } catch (RuntimeException e) {
            busy = false;
            return;
        }
        if (from + 4 < chunks.size()) {
            plugin.later(1, () -> read(w, tx, tz, chunks, from + 4, got));
            return;
        }
        boolean nether = w.getEnvironment() == World.Environment.NETHER;
        int min = lowest(w), max = nether ? 127 : w.getMaxHeight();
        String world = id(w);
        plugin.async(() -> {
            try {
                draw(world, tx, tz, got, min, max, nether);
            } catch (Exception e) {
                plugin.getLogger().fine("Carte : " + e);
            } finally {
                plugin.later(1, () -> busy = false);
            }
        });
    }

    private static int lowest(World w) {
        try {
            return w.getMinHeight();
        } catch (NoSuchMethodError e) {
            return 0; // Minecraft 1.16
        }
    }

    private void draw(String world, int tx, int tz, List<ChunkSnapshot> chunks, int min, int max, boolean nether) throws Exception {
        File f = new File(dir, world + "~" + tx + "~" + tz + ".png");
        BufferedImage img = new BufferedImage(SIZE, SIZE, BufferedImage.TYPE_INT_ARGB);
        if (f.isFile()) {
            BufferedImage was = ImageIO.read(f);
            if (was != null && was.getWidth() == SIZE && was.getHeight() == SIZE) img.getGraphics().drawImage(was, 0, 0, null);
        }
        int[] before = img.getRGB(0, 0, SIZE, SIZE, null, 0, SIZE);
        int[] high = new int[SIZE * SIZE], rgb = new int[SIZE * SIZE], deep = new int[SIZE * SIZE];
        Arrays.fill(high, Integer.MIN_VALUE);
        for (ChunkSnapshot c : chunks) {
            int ox = (c.getX() - tx * 8) * 16, oz = (c.getZ() - tz * 8) * 16;
            for (int x = 0; x < 16; x++) for (int z = 0; z < 16; z++) {
                int i = (oz + z) * SIZE + ox + x;
                int y = nether ? 100 : Math.min(max - 1, c.getHighestBlockYAt(x, z));
                if (nether) while (y > min && !c.getBlockType(x, y, z).isAir()) y--; // sous le plafond du Nether
                int col = 0;
                while (y >= min && (col = color(c.getBlockType(x, y, z))) == 0) y--;
                if (y < min) continue;
                if (c.getBlockType(x, y, z) == Material.WATER) {
                    int d = y;
                    while (d > min && d > y - 12 && c.getBlockType(x, d, z) == Material.WATER) d--;
                    deep[i] = y - d;
                }
                high[i] = y;
                rgb[i] = col;
            }
        }
        // Relief : plus clair quand le sol monte vers le nord, plus sombre quand il descend.
        for (int z = 0; z < SIZE; z++) for (int x = 0; x < SIZE; x++) {
            int i = z * SIZE + x;
            if (high[i] == Integer.MIN_VALUE) continue;
            int north = z > 0 && high[i - SIZE] != Integer.MIN_VALUE ? high[i - SIZE] : high[i];
            double l = deep[i] > 0 ? 1.06 - deep[i] * 0.04 : high[i] > north ? 1.12 : high[i] < north ? 0.84 : 1;
            img.setRGB(x, z, 0xff000000 | shade(rgb[i] >> 16 & 255, l) << 16 | shade(rgb[i] >> 8 & 255, l) << 8 | shade(rgb[i] & 255, l));
        }
        int[] after = img.getRGB(0, 0, SIZE, SIZE, null, 0, SIZE);
        int hash = Arrays.hashCode(after);
        String key = world + "~" + tx + "~" + tz;
        synchronized (sent) {
            if (Integer.valueOf(hash).equals(sent.get(key))) return;
        }
        if (!Arrays.equals(before, after)) {
            dir.mkdirs();
            ImageIO.write(img, "png", f);
        }
        send(world, tx, tz, img);
        synchronized (sent) {
            sent.put(key, hash);
        }
    }

    private void resend(File f) {
        String[] k = f.getName().replace(".png", "").split("~");
        try {
            BufferedImage img = ImageIO.read(f);
            if (k.length == 3 && img != null && !plugin.hiddenWorld(k[0])) send(k[0], Integer.parseInt(k[1]), Integer.parseInt(k[2]), img);
        } catch (Exception ignored) {
            // image abîmée : elle sera redessinée
        }
    }

    private void send(String world, int x, int z, BufferedImage img) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        plugin.link().send(Json.obj("op", "TILE", "world", world, "x", x, "z", z, "png", Base64.getEncoder().encodeToString(out.toByteArray())));
    }

    private static int shade(int c, double l) {
        return (int) Math.max(0, Math.min(255, c * l));
    }

    /** Couleur d'un bloc vu du dessus ; 0 : on voit au travers. */
    private synchronized int color(Material m) {
        return colors.computeIfAbsent(m, x -> pick(x.name()));
    }

    private static final String[][] BY_NAME = {
        { "WATER", "3f76c4" }, { "BUBBLE_COLUMN", "3f76c4" }, { "LAVA", "e2661a" }, { "GRASS_BLOCK", "6f9f45" }, { "MOSS", "5d7a2f" }, { "PODZOL", "6b4a24" }, { "MYCELIUM", "746a70" },
        { "CHERRY_LEAVES", "e6a9c8" }, { "AZALEA", "6b8738" }, { "SPRUCE_LEAVES", "3d5f3d" }, { "BIRCH_LEAVES", "69884a" }, { "LEAVES", "47742a" }, { "VINE", "47742a" },
        { "DIRT_PATH", "a98a4f" }, { "FARMLAND", "7a5232" }, { "MUD", "4a4440" }, { "DIRT", "866043" }, { "RED_SAND", "be6621" }, { "SANDSTONE", "d8cb9b" }, { "SOUL_SAND", "51403a" }, { "SAND", "dbd3a0" },
        { "GRAVEL", "857f7e" }, { "SNOW", "f4f8f8" }, { "BLUE_ICE", "74a8fd" }, { "ICE", "9dbdf5" }, { "CLAY", "a0a6b3" },
        { "NETHERRACK", "6f3635" }, { "CRIMSON", "7d2230" }, { "WARPED", "2b7272" }, { "NETHER", "2f171b" }, { "SOUL", "51403a" }, { "MAGMA", "8e3f1f" }, { "BASALT", "505156" }, { "BLACKSTONE", "2a2329" },
        { "END_STONE", "dbde9e" }, { "PURPUR", "a97ca9" }, { "CHORUS", "8a5f8a" }, { "OBSIDIAN", "14101f" }, { "DEEPSLATE", "4f4f52" }, { "TUFF", "6c6d66" }, { "CALCITE", "dfe0dc" },
        { "GRANITE", "95674f" }, { "DIORITE", "bcbcbc" }, { "ANDESITE", "888888" }, { "MOSSY", "6e775f" }, { "COBBLESTONE", "7f7f7f" }, { "STONE_BRICK", "7a7a7a" }, { "QUARTZ", "ebe5dd" }, { "PRISMARINE", "639c97" },
        { "WHEAT", "c9ae4a" }, { "CARROTS", "5d9a34" }, { "POTATOES", "5d9a34" }, { "BEETROOTS", "5d8a34" }, { "PUMPKIN", "c57618" }, { "MELON", "6f9020" }, { "HAY", "b5952a" }, { "CACTUS", "567f2b" }, { "LILY_PAD", "207f30" },
        { "MUSHROOM", "a5493f" }, { "DARK_OAK", "43301a" }, { "OAK", "a2834f" }, { "SPRUCE", "735531" }, { "BIRCH", "c0af79" }, { "JUNGLE", "a07351" }, { "ACACIA", "a85a32" }, { "MANGROVE", "763631" }, { "CHERRY", "e3b3ad" }, { "BAMBOO", "c3ad50" },
        { "COPPER", "c06c50" }, { "GOLD", "f6d03e" }, { "DIAMOND", "62ede4" }, { "EMERALD", "2acb57" }, { "LAPIS", "1e438c" }, { "REDSTONE", "af1805" }, { "IRON", "dcdcdc" }, { "COAL", "191919" }, { "AMETHYST", "8561bf" },
        { "BRICK", "976252" }, { "BOOKSHELF", "755f3b" }, { "GLOWSTONE", "ab8354" }, { "SEA_LANTERN", "acc7be" }, { "TERRACOTTA", "985e43" },
        { "LIGHT_BLUE_", "3aafd9" }, { "LIGHT_GRAY_", "8e8e86" }, { "WHITE_", "e9ecec" }, { "ORANGE_", "f07613" }, { "MAGENTA_", "bd44b3" }, { "YELLOW_", "f8c527" }, { "LIME_", "70b919" }, { "PINK_", "ed8dac" },
        { "GRAY_", "3e4447" }, { "CYAN_", "158991" }, { "PURPLE_", "792aac" }, { "BLUE_", "35399d" }, { "BROWN_", "724728" }, { "GREEN_", "546d1b" }, { "RED_", "a12722" }, { "BLACK_", "141519" },
    };
    private static final Set<String> THROUGH = Set.of("AIR", "CAVE_AIR", "VOID_AIR", "GLASS", "GLASS_PANE", "GRASS", "SHORT_GRASS", "TALL_GRASS", "FERN", "LARGE_FERN", "DEAD_BUSH", "TORCH", "WALL_TORCH", "REDSTONE_WIRE", "LIGHT", "BARRIER",
        "RAIL", "LEVER", "TRIPWIRE", "STRUCTURE_VOID", "SUGAR_CANE", "SEAGRASS", "TALL_SEAGRASS", "KELP", "KELP_PLANT", "BEDROCK", "DANDELION", "POPPY", "CORNFLOWER", "ALLIUM", "BLUE_ORCHID", "AZURE_BLUET", "OXEYE_DAISY", "LILY_OF_THE_VALLEY",
        "SUNFLOWER", "LILAC", "ROSE_BUSH", "PEONY", "SWEET_BERRY_BUSH", "LADDER", "CHAIN", "LANTERN", "SOUL_LANTERN", "SOUL_TORCH", "REPEATER", "COMPARATOR", "END_ROD");

    private static int pick(String n) {
        if (THROUGH.contains(n) || n.endsWith("_TULIP") || n.endsWith("_SAPLING") || n.endsWith("_BUTTON") || n.endsWith("_SIGN") || n.endsWith("_BANNER") || n.endsWith("_STAINED_GLASS_PANE")) return 0;
        for (String[] c : BY_NAME) if (n.contains(c[0])) return Integer.parseInt(c[1], 16) | 1;
        return 0x7d7d7d;
    }
}
