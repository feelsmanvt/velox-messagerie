package org.zouplin.minecraft;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Lecture et écriture JSON, sans dépendance : le plugin reste un seul petit fichier. */
final class Json {
    private final String s;
    private int i;

    private Json(String s) {
        this.s = s;
    }

    static Map<String, Object> obj(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int k = 0; k + 1 < kv.length; k += 2) m.put((String) kv[k], kv[k + 1]);
        return m;
    }

    static String write(Object o) {
        StringBuilder b = new StringBuilder();
        put(b, o);
        return b.toString();
    }

    private static void put(StringBuilder b, Object o) {
        if (o == null) b.append("null");
        else if (o instanceof Double d && (d.isNaN() || d.isInfinite())) b.append("null");
        else if (o instanceof Number || o instanceof Boolean) b.append(o);
        else if (o instanceof Map<?, ?> m) {
            b.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> e : m.entrySet()) {
                if (!first) b.append(',');
                first = false;
                put(b, String.valueOf(e.getKey()));
                b.append(':');
                put(b, e.getValue());
            }
            b.append('}');
        } else if (o instanceof Iterable<?> l) {
            b.append('[');
            boolean first = true;
            for (Object x : l) {
                if (!first) b.append(',');
                first = false;
                put(b, x);
            }
            b.append(']');
        } else {
            b.append('"');
            String t = o.toString();
            for (int k = 0; k < t.length(); k++) {
                char c = t.charAt(k);
                if (c == '"' || c == '\\') b.append('\\').append(c);
                else if (c < 32) b.append(String.format("\\u%04x", (int) c));
                else b.append(c);
            }
            b.append('"');
        }
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> parse(String s) {
        Json j = new Json(s);
        return j.value(0) instanceof Map<?, ?> m ? (Map<String, Object>) m : new LinkedHashMap<>();
    }

    private char peek() {
        while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
        if (i >= s.length()) throw new IllegalArgumentException("JSON incomplet");
        return s.charAt(i);
    }

    private Object value(int depth) {
        if (depth > 20) throw new IllegalArgumentException("JSON trop profond");
        char c = peek();
        if (c == '{') {
            Map<String, Object> m = new LinkedHashMap<>();
            i++;
            if (peek() == '}') { i++; return m; }
            while (true) {
                peek();
                String k = string();
                if (peek() != ':') throw new IllegalArgumentException("JSON");
                i++;
                m.put(k, value(depth + 1));
                char n = peek();
                i++;
                if (n == '}') return m;
                if (n != ',') throw new IllegalArgumentException("JSON");
            }
        }
        if (c == '[') {
            List<Object> l = new ArrayList<>();
            i++;
            if (peek() == ']') { i++; return l; }
            while (true) {
                l.add(value(depth + 1));
                char n = peek();
                i++;
                if (n == ']') return l;
                if (n != ',') throw new IllegalArgumentException("JSON");
            }
        }
        if (c == '"') return string();
        int from = i;
        while (i < s.length() && ",]}".indexOf(s.charAt(i)) < 0 && !Character.isWhitespace(s.charAt(i))) i++;
        String w = s.substring(from, i);
        return switch (w) {
            case "true" -> true;
            case "false" -> false;
            case "null" -> null;
            default -> Double.parseDouble(w);
        };
    }

    private String string() {
        if (s.charAt(i) != '"') throw new IllegalArgumentException("JSON");
        StringBuilder b = new StringBuilder();
        for (i++; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') { i++; return b.toString(); }
            if (c != '\\') { b.append(c); continue; }
            c = s.charAt(++i);
            switch (c) {
                case 'n' -> b.append('\n');
                case 't' -> b.append('\t');
                case 'r' -> b.append('\r');
                case 'b' -> b.append('\b');
                case 'f' -> b.append('\f');
                case 'u' -> { b.append((char) Integer.parseInt(s.substring(i + 1, i + 5), 16)); i += 4; }
                default -> b.append(c);
            }
        }
        throw new IllegalArgumentException("JSON");
    }
}
