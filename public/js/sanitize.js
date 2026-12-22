export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeHttpUrl(url) {
  if (!url) return '#';
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://www.dpmb.cz';
    const parsed = new URL(String(url), base);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return '#';
  } catch {
    return '#';
  }
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Safely renders a small Markdown subset (bold, inline code, bullet lists, paragraphs)
 * without greedy regex bugs across multiple lists.
 */
export function formatAiText(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const out = [];
  let inList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(escapeHtml(listMatch[1]))}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      if (line.trim() === '') {
        if (out.length > 0 && out[out.length - 1] !== '<br><br>' && out[out.length - 1] !== '</ul>') {
          out.push('<br><br>');
        }
      } else {
        if (
          out.length > 0 &&
          out[out.length - 1] !== '<br><br>' &&
          out[out.length - 1] !== '</ul>'
        ) {
          out.push('<br>');
        }
        out.push(formatInlineMarkdown(escapeHtml(line)));
      }
    }
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

export function formatTime(ms) {
  if (!ms) return '--:--:--';
  return new Date(ms).toLocaleTimeString('cs-CZ', { hour12: false });
}

export function bearingToCompass(deg) {
  const dirs = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];
  const norm = ((deg % 360) + 360) % 360;
  return dirs[Math.round(norm / 45) % 8];
}

export function formatDelayLabel(delaySec) {
  if (delaySec === null || delaySec === undefined || !Number.isFinite(delaySec)) {
    return { text: 'Bez odchylky', isLate: false, isOnTime: true };
  }
  const min = Math.round(delaySec / 60);
  if (min <= 0) {
    return { text: min === 0 ? 'Včas' : `${min} min`, isLate: false, isOnTime: true };
  }
  return { text: `+${min} min`, isLate: true, isOnTime: false };
}
