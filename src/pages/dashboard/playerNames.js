/**
 * Unificación de nombres de goleadores: el registro de cancha tiene los nombres
 * como los escribió el usuario ("Maxi Salas", "Tomas Galvan", "Leandro G. Pirez")
 * y Sofascore los trae completos ("Maximiliano Salas", "Tomás Galván",
 * "Leandro González Pírez"). Sin esto, el mismo jugador aparece dos veces.
 */

// Apodos frecuentes → nombre completo
const NICKNAMES = {
  maxi: 'maximiliano', nico: 'nicolas', seba: 'sebastian', nacho: 'ignacio', santi: 'santiago',
  gonza: 'gonzalo', facu: 'facundo', fede: 'federico', mati: 'matias', agus: 'agustin', rodri: 'rodrigo',
  lucho: 'luis', pipe: 'felipe', fran: 'franco', juanfer: 'juan fernando', juanma: 'juan manuel',
  enzito: 'enzo', tomi: 'tomas', lauti: 'lautaro', jony: 'jonathan', jona: 'jonathan',
};

const plain = s => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[^a-z. ]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

// "Leandro G. Pirez" → [{ t: 'leandro' }, { t: 'g', initial: true }, { t: 'pirez' }]
const tokens = name => plain(name).split(' ').filter(Boolean).flatMap(w => {
  const initial = /^[a-z]\.$/.test(w);
  const t = w.replace(/\./g, '');
  if (!t) return [];
  const full = NICKNAMES[t];
  return full ? full.split(' ').map(x => ({ t: x })) : [{ t, initial }];
});

// Una palabra del nombre corto coincide con una del largo
const sameWord = (a, b) =>
  a.t === b.t ||
  (a.initial && b.t.startsWith(a.t)) ||
  (b.initial && a.t.startsWith(b.t)) ||
  // "Maxi" ya se expande; esto cubre otros diminutivos que son prefijo ("Gonza", "Leo")
  (a.t.length >= 3 && b.t.length >= 3 && (a.t.startsWith(b.t) || b.t.startsWith(a.t)));

/**
 * ¿Son el mismo jugador? El apellido (última palabra) tiene que coincidir y
 * las palabras del nombre más corto tienen que aparecer, en orden, en el largo.
 */
export const samePlayer = (nameA, nameB) => {
  let a = tokens(nameA);
  let b = tokens(nameB);
  if (!a.length || !b.length) return false;
  if (a.length > b.length) [a, b] = [b, a];
  if (a[a.length - 1].t !== b[b.length - 1].t) return false;
  let j = 0;
  for (const tok of a) {
    while (j < b.length && !sameWord(tok, b[j])) j++;
    if (j === b.length) return false;
    j++;
  }
  return true;
};

const accents = s => (String(s).normalize('NFD').match(/[̀-ͯ]/g) || []).length;

/**
 * Dado un conteo { nombre: cantidad }, devuelve un Map nombre → nombre a mostrar.
 * Un nombre de una sola palabra ("Borja") se une sólo si coincide con un único grupo.
 */
export const canonicalNames = (counts) => {
  const names = Object.keys(counts).sort((a, b) => tokens(b).length - tokens(a).length);
  const groups = []; // [{ names: [] }]
  names.forEach(name => {
    const matches = groups.filter(g => g.names.some(n => samePlayer(n, name)));
    if (tokens(name).length === 1 ? matches.length === 1 : matches.length >= 1) {
      matches[0].names.push(name);
    } else {
      groups.push({ names: [name] });
    }
  });

  const result = new Map();
  groups.forEach(g => {
    // El más usado; a igualdad, el que tiene tildes y el más completo
    const display = [...g.names].sort((x, y) =>
      (counts[y] - counts[x]) || (accents(y) - accents(x)) || (y.length - x.length))[0];
    // Si hay una variante idéntica pero con tildes, mostrar esa
    const withAccents = g.names.find(n => plain(n) === plain(display) && accents(n) > accents(display));
    g.names.forEach(n => result.set(n, withAccents || display));
  });
  return result;
};

/**
 * Reescribe los goleadores de una lista de partidos con nombres unificados
 * (propios y rivales por separado).
 */
export const unifyScorerNames = (matches) => {
  const count = key => {
    const c = {};
    matches.forEach(m => (m[key] || []).forEach(g => { c[g.jugador] = (c[g.jugador] || 0) + 1; }));
    return canonicalNames(c);
  };
  const own = count('goles');
  const rival = count('golesRival');
  return matches.map(m => ({
    ...m,
    goles: (m.goles || []).map(g => ({ ...g, jugador: own.get(g.jugador) || g.jugador })),
    golesRival: (m.golesRival || []).map(g => ({ ...g, jugador: rival.get(g.jugador) || g.jugador })),
  }));
};
