import axios from 'axios';

/**
 * Servicio para extraer información de partidos desde Sofascore
 * En desarrollo: peticiones directas a Sofascore (sin proxy)
 * En producción: usa Vercel Serverless Function con ScraperAPI
 */

// Detectar si estamos en desarrollo o producción
const IS_DEV = import.meta.env.DEV;

// Proxy URL - Solo usado en producción
const PROXY_URL = '/api/sofascore';

/**
 * Función helper para hacer peticiones
 * En desarrollo: petición directa a Sofascore
 * En producción: a través del proxy con ScraperAPI
 */
// Tiempo máximo por petición: ScraperAPI es lento, pero nunca debe quedar colgado
const REQUEST_TIMEOUT_MS = 60000; // el proxy prueba varias estrategias en hasta ~55s

const requestSofascore = async (url) => {
  if (IS_DEV) {
    // En desarrollo: petición directa sin proxy
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept': 'application/json',
        'Accept-Language': 'es-ES,es;q=0.9',
        'Referer': 'https://www.sofascore.com/',
        'Origin': 'https://www.sofascore.com'
      },
      timeout: REQUEST_TIMEOUT_MS
    });
    return response;
  } else {
    // En producción: a través del proxy con ScraperAPI
    const proxyUrl = `${PROXY_URL}?url=${encodeURIComponent(url)}`;
    const response = await axios.get(proxyUrl, { timeout: REQUEST_TIMEOUT_MS });
    return response;
  }
};

// Caché en memoria de respuestas (el proxy es lento: cada petición tarda segundos).
// Las peticiones en curso se comparten, así una precarga no se duplica.
const responseCache = new Map(); // url -> { promise, expires }

const fetchFromSofascore = (url, ttlMs = 10 * 60 * 1000, force = false) => {
  const cached = responseCache.get(url);
  if (!force && cached && cached.expires > Date.now()) {
    return cached.promise;
  }

  const promise = requestSofascore(url).then(response => {
    // SofaScore a veces responde con un objeto de error en vez de los datos
    if (!response.data || response.data.error) {
      const detail = response.data?.error?.message || response.data?.error?.code || 'respuesta inválida';
      throw new Error(`SofaScore devolvió un error (${detail})`);
    }
    return response;
  });
  responseCache.set(url, { promise, expires: Date.now() + ttlMs });
  promise.catch(() => responseCache.delete(url));
  return promise;
};

/**
 * Extrae el ID del partido de la URL de Sofascore
 */
export const extractMatchId = (url) => {
  const match = url.match(/id[:\-](\d+)/);
  return match ? match[1] : null;
};

const matchEndpoints = (matchId) => [
  `https://api.sofascore.com/api/v1/event/${matchId}`,
  `https://api.sofascore.com/api/v1/event/${matchId}/lineups`,
  `https://api.sofascore.com/api/v1/event/${matchId}/incidents`
];

/**
 * Verifica si el partido pertenece al club seleccionado
 * @param {string} clubName - Nombre o nombre corto del club
 * @param {string} homeTeam - Nombre del equipo local
 * @param {string} awayTeam - Nombre del equipo visitante
 * @param {number} clubSofascoreId - ID de Sofascore del club (opcional)
 * @param {number} homeTeamId - ID del equipo local (opcional)
 * @param {number} awayTeamId - ID del equipo visitante (opcional)
 */
export const isMatchFromClub = (clubName, homeTeam, awayTeam, clubSofascoreId = null, homeTeamId = null, awayTeamId = null) => {
  // Si tenemos IDs de Sofascore, usarlos para comparación exacta (método más confiable)
  if (clubSofascoreId && (homeTeamId || awayTeamId)) {
    return clubSofascoreId === homeTeamId || clubSofascoreId === awayTeamId;
  }

  const normalizedClubName = clubName.toLowerCase().trim();
  const normalizedHome = homeTeam.toLowerCase().trim();
  const normalizedAway = awayTeam.toLowerCase().trim();

  // Primero intentar comparación exacta
  if (normalizedHome === normalizedClubName || normalizedAway === normalizedClubName) {
    return true;
  }

  // Si no hay match exacto, verificar que el nombre del club esté presente
  // pero asegurándonos de que no es parte de otro nombre más largo
  const homeMatch = normalizedHome.includes(normalizedClubName);
  const awayMatch = normalizedAway.includes(normalizedClubName);

  // Verificar que si hay match, no sea un falso positivo
  // (ej: "independiente" no debe matchear con "independiente rivadavia")
  if (homeMatch) {
    // Si el nombre del equipo es más largo que el del club, verificar que no sea otro equipo
    if (normalizedHome.length > normalizedClubName.length) {
      // Si hay palabras adicionales después del nombre del club, es probablemente otro equipo
      const words = normalizedHome.split(/\s+/);
      const clubWords = normalizedClubName.split(/\s+/);
      // Verificar que todas las palabras del club estén presentes en el mismo orden
      return words.join(' ').startsWith(clubWords.join(' '));
    }
    return true;
  }

  if (awayMatch) {
    if (normalizedAway.length > normalizedClubName.length) {
      const words = normalizedAway.split(/\s+/);
      const clubWords = normalizedClubName.split(/\s+/);
      return words.join(' ').startsWith(clubWords.join(' '));
    }
    return true;
  }

  return false;
};

/**
 * Obtiene datos del partido desde la API de Sofascore
 * La API pública de Sofascore: https://api.sofascore.com/api/v1/event/{matchId}
 * @param {string} matchUrl - URL del partido en Sofascore
 * @param {Object} userClub - Objeto con datos del club del usuario (opcional)
 */
export const fetchMatchData = async (matchUrl, userClub = null) => {
  try {
    const matchId = extractMatchId(matchUrl);
    if (!matchId) {
      throw new Error('URL inválida de Sofascore');
    }

    // Endpoints de la API de Sofascore
    const [eventUrl, lineupsUrl, incidentsUrl] = matchEndpoints(matchId);

    // Hacer peticiones en paralelo (directas en DEV, proxy en PROD).
    // Los DT son opcionales: si fallan, el partido se carga igual.
    const [eventResponse, lineupsResponse, incidentsResponse, managersResponse] = await Promise.all([
      fetchFromSofascore(eventUrl),
      fetchFromSofascore(lineupsUrl),
      fetchFromSofascore(incidentsUrl),
      fetchFromSofascore(`https://api.sofascore.com/api/v1/event/${matchId}/managers`, 24 * 60 * 60 * 1000).catch(() => null),
    ]);

    const eventData = eventResponse.data.event;
    const lineupsData = lineupsResponse.data;
    const incidentsData = incidentsResponse.data.incidents;

    // Calcular tiempo total del partido incluyendo tiempo de adición y alargue.
    // Sofascore: status 110 = terminó en el alargue, 120 = terminó por penales.
    const t = eventData.time || {};
    const wentToExtraTime =
      [110, 120].includes(eventData.status?.code) ||
      eventData.homeScore?.overtime !== undefined ||
      eventData.awayScore?.overtime !== undefined ||
      incidentsData.some(i => !['period', 'penaltyShootout'].includes(i.incidentType) && (i.time || 0) > 90);
    const totalMatchMinutes = 90 + (t.injuryTime1 || 0) + (t.injuryTime2 || 0) +
      (wentToExtraTime ? 30 + (t.injuryTime3 || 0) + (t.injuryTime4 || 0) : 0);

    // Minuto de reloj (p. ej. 70, 90+3, 105) → minutos realmente transcurridos,
    // sumando el adicional de los tiempos anteriores
    const elapsed = (time = 0, added = 0) => {
      const before = time <= 45 ? 0
        : time <= 90 ? (t.injuryTime1 || 0)
          : time <= 105 ? (t.injuryTime1 || 0) + (t.injuryTime2 || 0)
            : (t.injuryTime1 || 0) + (t.injuryTime2 || 0) + (t.injuryTime3 || 0);
      return Math.min(totalMatchMinutes, time + before + (added || 0));
    };

    // Procesar datos del partido
    const homeScore = eventData.homeScore?.display || 0;
    const awayScore = eventData.awayScore?.display || 0;

    const startDate = new Date(eventData.startTimestamp * 1000);
    const pad = n => String(n).padStart(2, '0');
    const matchInfo = {
      extraTime: wentToExtraTime,
      date: startDate.toLocaleDateString('es-AR'),
      isoDate: `${startDate.getFullYear()}-${pad(startDate.getMonth() + 1)}-${pad(startDate.getDate())}`,
      stadium: eventData.venue?.stadium?.name || eventData.venue?.name || '',
      homeTeam: eventData.homeTeam.name,
      awayTeam: eventData.awayTeam.name,
      competition: eventData.tournament.name,
      // Texto completo para reconocer la competencia ("…Clausura", "…Apertura")
      competitionDetail: [eventData.tournament?.name, eventData.season?.name, eventData.tournament?.uniqueTournament?.name].filter(Boolean).join(' · '),
      round: eventData.roundInfo?.round || '',
      roundName: eventData.roundInfo?.name || '',
      score: `${homeScore} - ${awayScore}`,
      homeScore: homeScore,
      awayScore: awayScore
    };

    // Si se proporcionó un club de usuario, verificar que el partido sea de ese club
    if (userClub) {
      const homeTeamId = eventData.homeTeam.id;
      const awayTeamId = eventData.awayTeam.id;
      const clubSofascoreId = userClub.sofascoreId;

      const isFromUserClub = isMatchFromClub(
        userClub.shortName,
        eventData.homeTeam.name,
        eventData.awayTeam.name,
        clubSofascoreId,
        homeTeamId,
        awayTeamId
      ) || isMatchFromClub(
        userClub.name,
        eventData.homeTeam.name,
        eventData.awayTeam.name,
        clubSofascoreId,
        homeTeamId,
        awayTeamId
      );

      if (!isFromUserClub) {
        throw new Error(`Este partido no es de ${userClub.name}. Por favor, ingresa un partido de tu club.`);
      }
    }

    // Determinar si el club del usuario jugó como local o visitante
    let isUserTeamHome, userTeam, rival;

    if (userClub) {
      const homeTeamId = eventData.homeTeam.id;
      const awayTeamId = eventData.awayTeam.id;
      const clubSofascoreId = userClub.sofascoreId;

      // Verificar si es el equipo local usando IDs (más confiable)
      if (clubSofascoreId) {
        isUserTeamHome = homeTeamId === clubSofascoreId;
      } else {
        // Fallback a comparación por nombre
        isUserTeamHome = isMatchFromClub(userClub.shortName, eventData.homeTeam.name, '', clubSofascoreId, homeTeamId, null) ||
                         isMatchFromClub(userClub.name, eventData.homeTeam.name, '', clubSofascoreId, homeTeamId, null);
      }
    } else {
      // Fallback para compatibilidad con código existente (busca River)
      isUserTeamHome = eventData.homeTeam.name.includes('River');
    }

    userTeam = isUserTeamHome ? 'home' : 'away';
    rival = isUserTeamHome ? eventData.awayTeam.name : eventData.homeTeam.name;

    // Determinar resultado del partido para el equipo del usuario
    const userScore = isUserTeamHome ? matchInfo.homeScore : matchInfo.awayScore;
    const rivalScore = isUserTeamHome ? matchInfo.awayScore : matchInfo.homeScore;

    let result;
    if (userScore > rivalScore) {
      result = 'win';
    } else if (userScore < rivalScore) {
      result = 'loss';
    } else {
      result = 'draw';
    }

    // DT del club en ese partido (nombre completo de Sofascore)
    const managers = managersResponse?.data;
    matchInfo.manager = (isUserTeamHome ? managers?.homeManager : managers?.awayManager)?.name || '';

    // Agregar información del resultado al matchInfo
    matchInfo.userTeam = userTeam;
    matchInfo.result = result;
    matchInfo.userScore = userScore;
    matchInfo.rivalScore = rivalScore;
    matchInfo.rival = rival;

    // Procesar alineaciones del club del usuario
    const userLineup = lineupsData[userTeam];
    const players = [];

    // Sofascore incluye TODOS los jugadores en "players" (titulares + suplentes)
    // Necesitamos diferenciarlos usando la propiedad "substitute"
    if (userLineup.players) {
      userLineup.players.forEach(player => {
        const isSubstitute = player.substitute === true;

        const playerData = {
          id: player.player.id,
          name: player.player.name,
          position: player.position || 'N/A',
          shirtNumber: player.shirtNumber || '',
          starter: !isSubstitute,
          substitute: isSubstitute,
          goals: 0,
          assists: 0,
          minutesPlayed: isSubstitute ? 0 : totalMatchMinutes, // Titulares juegan tiempo total con adición
          yellowCard: false,
          redCard: false,
          played: !isSubstitute, // Titulares siempre jugaron, suplentes por defecto no
          sofascoreRating: player.statistics?.rating || null // Valoración de Sofascore (1-10)
        };
        players.push(playerData);
      });
    }

    // Ordenar incidentes por tiempo para procesar las sustituciones en orden correcto
    const sortedIncidents = [...incidentsData].sort((a, b) => (a.time || 0) - (b.time || 0));

    // Procesar incidentes (goles, asistencias, tarjetas, sustituciones)
    sortedIncidents.forEach(incident => {
      const isUserTeamIncident = incident.isHome === isUserTeamHome;
      if (!isUserTeamIncident) return;

      const playerId = incident.player?.id;
      const player = players.find(p => p.id === playerId);

      if (player) {
        switch (incident.incidentType) {
          case 'goal':
            player.goals += 1;
            break;
          case 'card':
            if (incident.incidentClass === 'yellow') {
              player.yellowCard = true;
            } else if (incident.incidentClass === 'red') {
              player.redCard = true;
            }
            break;
        }
      }

      // Procesar asistencias
      if (incident.incidentType === 'goal' && incident.assist1) {
        const assistPlayer = players.find(p => p.id === incident.assist1.id);
        if (assistPlayer) {
          assistPlayer.assists += 1;
        }
      }

      // Procesar sustituciones para calcular minutos jugados
      if (incident.incidentType === 'substitution') {
        const minute = elapsed(incident.time || 0, incident.addedTime);

        // Jugador que sale
        if (incident.playerOut) {
          const playerOut = players.find(p => p.id === incident.playerOut.id);
          if (playerOut) {
            // Si tiene lastEntryMinute válido, significa que volvió a salir después de entrar
            if (typeof playerOut.lastEntryMinute === 'number') {
              playerOut.minutesPlayed += (minute - playerOut.lastEntryMinute);
              delete playerOut.lastEntryMinute;
            } else if (playerOut.starter) {
              // Es titular saliendo por primera vez
              playerOut.minutesPlayed = minute;
            }
          }
        }

        // Jugador que entra
        if (incident.playerIn) {
          const playerIn = players.find(p => p.id === incident.playerIn.id);
          if (playerIn) {
            playerIn.lastEntryMinute = minute;
            playerIn.played = true;
          }
        }
      }
    });

    // Al final, calcular minutos para jugadores que siguieron en cancha
    players.forEach(player => {
      if (typeof player.lastEntryMinute === 'number') {
        player.minutesPlayed += (totalMatchMinutes - player.lastEntryMinute);
      }
      delete player.lastEntryMinute;
      // Quien entró aunque sea para patear un penal cuenta al menos 1 minuto
      if (player.played && player.minutesPlayed < 1) player.minutesPlayed = 1;
    });

    // Goles de cada equipo (para el registro de partidos en la cancha).
    // En un autogol, Sofascore marca como isHome al equipo beneficiado y
    // player es quien la metió en contra: queda en la lista del beneficiado.
    const goalType = cls => (cls === 'penalty' ? 'penal' : cls === 'ownGoal' ? 'autogol' : 'gol');
    const goalEvents = sortedIncidents.filter(i => i.incidentType === 'goal' && i.player?.name);
    const goals = {
      user: goalEvents.filter(i => i.isHome === isUserTeamHome).map(i => ({ jugador: i.player.name, tipo: goalType(i.incidentClass), minuto: i.time ?? null })),
      rival: goalEvents.filter(i => i.isHome !== isUserTeamHome).map(i => ({ jugador: i.player.name, tipo: goalType(i.incidentClass), minuto: i.time ?? null })),
    };
    const homePen = eventData.homeScore?.penalties;
    const awayPen = eventData.awayScore?.penalties;
    const penalties = homePen !== undefined && awayPen !== undefined
      ? { club: isUserTeamHome ? homePen : awayPen, rival: isUserTeamHome ? awayPen : homePen }
      : null;

    return {
      matchInfo: {
        ...matchInfo,
        rival
      },
      players,
      goals,
      penalties
    };

  } catch (error) {
    console.error('Error fetching match data:', error);

    // Si es error de validación del club, lanzar ese mensaje específico
    if (error.message && error.message.includes('no es de')) {
      throw error;
    }

    if (error.code === 'ECONNABORTED') {
      throw new Error('SofaScore tardó demasiado en responder. Probá de nuevo en un momento.');
    }
    if (error.response?.status >= 500 || error.message?.startsWith('SofaScore devolvió')) {
      const detail = error.response?.data?.message ? `: ${error.response.data.message}` : '';
      throw new Error(`No se pudo conectar con SofaScore${error.response?.status ? ` (error ${error.response.status})` : ''}${detail}. Probá de nuevo en un momento.`);
    }

    throw new Error('URL de partido inválida o no se pudo obtener los datos. Verifica que la URL sea correcta.');
  }
};

const lastEventsUrl = (teamId) => `https://api.sofascore.com/api/v1/team/${teamId}/events/last/0`;
const LAST_EVENTS_TTL = 5 * 60 * 1000;

/**
 * Precarga la lista de últimos partidos del club (no bloqueante),
 * para que "Valorar Último Partido" responda más rápido.
 */
export const prefetchLastMatches = (teamId) => {
  if (!teamId) return;
  fetchFromSofascore(lastEventsUrl(teamId), LAST_EVENTS_TTL).catch(() => {});
};

/**
 * Precarga los datos de un partido (evento, alineaciones, incidencias)
 */
export const prefetchMatchData = (matchUrl) => {
  const matchId = extractMatchId(matchUrl || '');
  if (!matchId) return;
  matchEndpoints(matchId).forEach(url => fetchFromSofascore(url).catch(() => {}));
};

/**
 * Historial de partidos del club hasta una fecha (aaaa-mm-dd), recorriendo
 * las páginas de "últimos partidos" de Sofascore (máx. maxPages pedidos).
 * Devuelve un Map fecha → evento.
 */
export const fetchTeamHistory = async (teamId, sinceIso, maxPages = 12) => {
  const byDate = new Map();
  const pad = n => String(n).padStart(2, '0');
  for (let page = 0; page < maxPages; page++) {
    const url = `https://api.sofascore.com/api/v1/team/${teamId}/events/last/${page}`;
    const response = await fetchFromSofascore(url, 60 * 60 * 1000);
    const events = response.data?.events || [];
    events.forEach(e => {
      const d = new Date(e.startTimestamp * 1000);
      byDate.set(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, e);
    });
    const oldest = Math.min(...events.map(e => e.startTimestamp));
    const oldestIso = events.length ? new Date(oldest * 1000).toISOString().slice(0, 10) : '';
    if (!response.data?.hasNextPage || !events.length || oldestIso <= sinceIso) break;
  }
  return byDate;
};

/**
 * Una página del historial de partidos del club (Sofascore pagina de a ~30,
 * del más reciente al más antiguo). Sólo partidos terminados.
 */
export const fetchTeamEventsPage = async (teamId, page = 0) => {
  const url = `https://api.sofascore.com/api/v1/team/${teamId}/events/last/${page}`;
  const response = await fetchFromSofascore(url, page === 0 ? LAST_EVENTS_TTL : 60 * 60 * 1000);
  const now = Math.floor(Date.now() / 1000);
  const events = (response.data?.events || [])
    .filter(e => e.status?.type === 'finished' && e.startTimestamp < now)
    .sort((a, b) => b.startTimestamp - a.startTimestamp);
  return { events, hasNextPage: !!response.data?.hasNextPage };
};

/**
 * Goles de un partido (para el registro de cancha), desde el punto de vista del club
 */
export const fetchMatchGoals = async (matchId, isUserTeamHome) => {
  const url = `https://api.sofascore.com/api/v1/event/${matchId}/incidents`;
  const response = await fetchFromSofascore(url, 24 * 60 * 60 * 1000);
  const incidents = [...(response.data?.incidents || [])].sort((a, b) => (a.time || 0) - (b.time || 0));
  const goalType = cls => (cls === 'penalty' ? 'penal' : cls === 'ownGoal' ? 'autogol' : 'gol');
  const goals = incidents.filter(i => i.incidentType === 'goal' && i.player?.name);
  return {
    user: goals.filter(i => i.isHome === isUserTeamHome).map(i => ({ jugador: i.player.name, tipo: goalType(i.incidentClass) })),
    rival: goals.filter(i => i.isHome !== isUserTeamHome).map(i => ({ jugador: i.player.name, tipo: goalType(i.incidentClass) })),
  };
};

/**
 * DT del club en un partido (nombre completo), o '' si Sofascore no lo tiene
 */
export const fetchMatchManager = async (matchId, isUserTeamHome) => {
  const url = `https://api.sofascore.com/api/v1/event/${matchId}/managers`;
  const response = await fetchFromSofascore(url, 24 * 60 * 60 * 1000);
  const m = isUserTeamHome ? response.data?.homeManager : response.data?.awayManager;
  return m?.name || '';
};

/**
 * URL de Sofascore de un evento (en el formato que entiende extractMatchId)
 */
export const eventUrl = (event) => `https://www.sofascore.com/football/match/${event.slug || ''}#id:${event.id}`;

/**
 * Obtiene el último partido del club desde su página de equipo
 * @param {number} teamId - ID del equipo en Sofascore
 * @returns {string|null} URL del último partido o null si no encuentra
 */
export const getLastMatchUrl = async (teamId) => {
  let response;
  try {
    // Obtener los últimos eventos del equipo
    response = await fetchFromSofascore(lastEventsUrl(teamId), LAST_EVENTS_TTL);
  } catch (firstError) {
    // Reintentar una vez sin caché (el proxy falla a veces de forma intermitente),
    // salvo que haya sido un timeout: reintentar duplicaría la espera
    try {
      if (firstError.code === 'ECONNABORTED') throw firstError;
      response = await fetchFromSofascore(lastEventsUrl(teamId), LAST_EVENTS_TTL, true);
    } catch (error) {
      console.error('Error obteniendo último partido:', error);
      const status = error.response?.status;
      const detail = error.code === 'ECONNABORTED'
        ? 'SofaScore tardó demasiado en responder'
        : error.response?.data?.message || error.message;
      throw new Error(`No se pudo conectar con SofaScore${status ? ` (error ${status})` : ''}: ${detail}. Probá de nuevo en un momento.`);
    }
  }

  try {
    const now = Math.floor(Date.now() / 1000); // Timestamp actual en segundos

    if (response.data && response.data.events && response.data.events.length > 0) {
      // Buscar el partido terminado más reciente (mayor timestamp que ya ocurrió)
      const finishedMatches = response.data.events.filter(
        event => event.status?.type === 'finished' && event.startTimestamp < now
      );

      // Ordenar por timestamp descendente (más reciente primero)
      finishedMatches.sort((a, b) => b.startTimestamp - a.startTimestamp);

      const finishedMatch = finishedMatches[0];

      if (finishedMatch) {
        // Construir la URL del partido en el formato que espera extractMatchId
        const slug = finishedMatch.slug || '';
        const matchId = finishedMatch.id;
        return `https://www.sofascore.com/football/match/${slug}#id:${matchId}`;
      }
    }

    return null;
  } catch (error) {
    console.error('Error procesando último partido:', error);
    return null;
  }
};
