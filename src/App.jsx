import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './supabase.js';

const CATEGORIES = ['Africa','Asia','Europe','North America','South America','Oceania','World Mix'];
const flagUrl = code => `https://flagcdn.com/w640/${String(code || '').toLowerCase()}.png`;
const asArray = value => Array.isArray(value) ? value : [];
const first = (...values) => values.find(v => v !== undefined && v !== null);

// Accepts the JSON shape returned by get_game_state and keeps the UI resilient
// to harmless differences in nested key naming.
function normalizeState(raw, currentUserId) {
  if (!raw) return null;
  const room = raw.room || raw.game_room || raw;
  const round = raw.current_round_data || raw.round_details || (typeof raw.current_round === 'object' ? raw.current_round : null) || raw.round || raw.active_round || {};
  const rawPlayers = first(raw.players, raw.room_players, room.players, []);
  const players = asArray(rawPlayers).map(p => ({
    id: first(p.id, p.player_id), userId: first(p.user_id, p.userId),
    name: first(p.display_name, p.name, 'Player'), team: p.team ?? null,
    score: Number(p.score || 0), isHost: Boolean(first(p.is_host, p.isHost, false)),
    isYou: Boolean(first(p.is_you, p.isYou, p.user_id && currentUserId ? p.user_id === currentUserId : false))
  }));
  const teamRows = first(raw.teams, raw.team_scores, raw.team_leaderboard, []);
  const teams = asArray(teamRows).map(t => ({
    name: first(t.team, t.name), score: Number(t.score || 0),
    members: asArray(first(t.members, t.players, [])).map(m => typeof m === 'string' ? m : first(m.display_name,m.name,'Player'))
  }));
  const roundStatus = first(round.status, raw.round_status);
  const revealed = roundStatus === 'revealed' || Boolean(first(round.revealed_country, raw.revealed_country));
  const country = first(round.revealed_country, raw.revealed_country, round.country, {});
  const activePlayerId = first(round.active_player_id, raw.active_player_id, raw.current_player?.id);
  const activeTeam = first(round.active_team, raw.active_team, raw.current_team);
  const seconds = Number(first(round.seconds_remaining, raw.seconds_remaining, raw.seconds_left, 0));
  const category = first(room.category, raw.category, 'World Mix');
  const mode = first(room.game_mode, room.mode, raw.game_mode, raw.mode, 'individual');
  const cardType = first(room.card_type, raw.card_type, 'single');
  const currentRound = Number(first(room.current_round, raw.current_round_number, round.round_number, 1));
  const totalRounds = Number(first(room.total_rounds, raw.total_rounds, 10));
  const status = first(room.status, raw.status, 'waiting');
  const hostId = first(room.host_id, raw.host_id);
  const me = players.find(p => p.isYou);
  const currentPlayer = players.find(p => p.id === activePlayerId);
  const myTurn = mode === 'group' ? Boolean(me?.team && me.team === activeTeam) : Boolean(me && currentPlayer && me.id === currentPlayer.id);
  const countryCode = first(round.country_code, round.flag_code, raw.country_code);
  const imageUrl = first(round.flag_url, raw.flag_url);
  const answer = first(
  typeof country === 'string' ? country : null,
  country?.country_name,
  country?.name,
  round.country_name,
  raw.country_name,
  null
);
  return {
    raw, roomId: first(room.id, raw.room_id), code: first(room.room_code, raw.room_code, raw.code),
    hostId, mode, cardType, category, status, currentRound, totalRounds,
    players, teams, me, isHost: Boolean(me?.isHost || (me?.userId && hostId === me.userId)),
    activePlayerId, activeTeam, activeName: mode === 'group' ? `TEAM ${activeTeam || ''}` : (currentPlayer?.name || 'PLAYER'),
    myTurn, secondsLeft: Math.max(0, seconds), phase: status === 'waiting' ? 'waiting' : status === 'finished' ? 'finished' : revealed ? 'reveal' : 'question',
    question: (countryCode || imageUrl) ? { code: countryCode, imageUrl, hint: first(round.hint, raw.hint, null), answer: revealed ? answer : null } : null,
    correct: first(round.is_correct, raw.is_correct, null),
    lastAnswer: first(round.submitted_answer, raw.submitted_answer, null),
    winner: first(raw.winner, raw.winner_name, null),
    message: first(raw.message, null)
  };
}

function App() {
  const [name,setName] = useState('');
  const [code,setCode] = useState('');
  const [mode,setMode] = useState('individual');
  const [cardType,setCardType] = useState('single');
  const [category,setCategory] = useState('World Mix');
  const [state,setState] = useState(null);
  const [answer,setAnswer] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [ready,setReady] = useState(false);
  const [userId,setUserId] = useState(null);
  const advanceLock = useRef(false);
  const revealTimer = useRef(null);

  useEffect(() => {
    let alive = true;
    async function init() {
      if (!supabase) { setError('Add your Supabase URL and publishable key to the .env file, then restart the app.'); return; }
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) { if (alive) { setUserId(session.user.id); setReady(true); } return; }
      const { data, error: authError } = await supabase.auth.signInAnonymously();
      if (!alive) return;
      if (authError) setError(`Anonymous sign-in failed: ${authError.message}`);
      else { setUserId(data.user.id); setReady(true); }
    }
    init();
    return () => { alive = false; };
  }, []);

  const callRpc = useCallback(async (fn, args = {}) => {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error: rpcError } = await supabase.rpc(fn, args);
    if (rpcError) throw rpcError;
    if (data?.error) throw new Error(data.error);
    return data;
  }, []);

  const refresh = useCallback(async roomCode => {
  if (!roomCode) return;

  try {
    const data = await callRpc('get_game_state', {
      p_room_code: roomCode
    });

    console.log('GAME STATE FROM SUPABASE:', JSON.stringify(data, null, 2));

    const normalized = normalizeState(data, userId);

    if (normalized) {
      let roundChampion = null;

      if (normalized.phase === 'reveal') {
        try {
          roundChampion = await callRpc('get_round_champion', {
            p_room_code: roomCode
          });
        } catch (championError) {
          console.error('Could not retrieve round champion:', championError);
        }
      }

      setState({
        ...normalized,
        roundChampion
      });
    }
  } catch (e) {
    setError(e.message || 'Could not refresh game state.');
  }
}, [callRpc, userId]);

  useEffect(() => {
    if (!state?.code || !ready) return;
    const timer = setInterval(() => refresh(state.code), 1000);
    return () => clearInterval(timer);
  }, [state?.code, ready, refresh]);

  useEffect(() => { setAnswer(''); }, [state?.currentRound, state?.phase]);

  useEffect(() => {
    if (!state || !state.isHost || state.status !== 'playing') return;
    if (state.phase === 'reveal') {
      if (revealTimer.current) clearTimeout(revealTimer.current);
      revealTimer.current = setTimeout(async () => {
        if (advanceLock.current) return;
        advanceLock.current = true;
        try { await callRpc('advance_game_turn', { p_room_code: state.code }); await refresh(state.code); }
        catch (e) { setError(e.message || 'Could not advance the turn.'); }
        finally { advanceLock.current = false; }
      }, 3000);
      return () => clearTimeout(revealTimer.current);
    }
    if (state.phase === 'question' && state.secondsLeft <= 0 && !advanceLock.current) {
      advanceLock.current = true;
      callRpc('advance_game_turn', { p_room_code: state.code })
        .then(() => refresh(state.code)).catch(e => setError(e.message || 'Could not advance after timeout.'))
        .finally(() => { advanceLock.current = false; });
    }
  }, [state?.phase, state?.secondsLeft, state?.code, state?.isHost, state?.status, state?.currentRound, callRpc, refresh]);

  const scores = useMemo(() => state?.mode === 'individual'
    ? [...(state?.players || [])].sort((a,b)=>b.score-a.score)
    : [...(state?.teams || [])].sort((a,b)=>b.score-a.score), [state]);
	const overallChampions = useMemo(() => {
  if (!scores.length) return [];

  const highestScore = scores[0].score;

  return scores.filter(player => player.score === highestScore);
}, [scores]);

  async function action(fn, args, after) {
    setError(''); setBusy(true);
    try { const result = await callRpc(fn, args); await after?.(result); }
    catch (e) { setError(e.message || 'Something went wrong. Please try again.'); }
    finally { setBusy(false); }
  }
  async function create() {
    await action('create_game_room', { p_display_name:name.trim(), p_game_mode:mode, p_card_type:cardType, p_category:category }, async result => {
      const roomCode = result.room_code || result.code;
      setCode(roomCode); await refresh(roomCode);
    });
  }
  async function join() {
    await action('join_game_room', { p_room_code:code.trim().toUpperCase(), p_display_name:name.trim() }, async result => {
      const roomCode = result.room_code || code.trim().toUpperCase(); setCode(roomCode); await refresh(roomCode);
    });
  }
  async function start() {
    if (!state?.code) return;
    await action('start_game', { p_room_code:state.code }, () => refresh(state.code));
  }
  async function nextGame() {
  if (!state?.code) return;

  const isCurrentHost =
    state.isHost || state.players.some(p => p.isHost && p.isYou);

  if (!isCurrentHost) return;

  await action(
    'rematch_game',
    { p_room_code: state.code },
    () => refresh(state.code)
  );
}

function leaveArena() {
  setState(null);
  setCode('');
  setAnswer('');
  setError('');
}
  async function submit(e) {
    e?.preventDefault(); if (!answer.trim() || !state?.code) return;
    await action('submit_game_answer', { p_room_code:state.code, p_submitted_answer:answer.trim() }, () => refresh(state.code));
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(state.code); setError('Room code copied.'); }
    catch { setError(`Share this room code: ${state.code}`); }
  }

  if (!state) return <main className="app"><header><div className="logo">🌍<b>FUN WITH FLAGS</b>
  <small style={{display:'block', marginLeft:'38px', fontSize:'11px', letterSpacing:'3px', fontWeight:'800', color:'#16834a'}}>
    SPOTLITE GAMES
  </small>
</div><span className="online">MULTIPLAYER • ONLINE</span></header><section className="welcome"><div className="kicker">A WORLD OF FLAGS. ONE BIG CHALLENGE.</div><h1>See the flag.<br/><i>Name the country.</i></h1><p className="intro">A fast, friendly geography challenge for friends, families, classrooms and curious minds everywhere.</p><div className="setup">
    <label>YOUR PLAYER NAME</label><input value={name} onChange={e=>setName(e.target.value)} placeholder="Enter your name" maxLength={20}/>
    <div className="choice-title">CHOOSE YOUR GAME MODE</div><div className="choices"><button className={mode==='individual'?'choice selected':'choice'} onClick={()=>setMode('individual')}><b>👤 Individual</b><small>Everyone plays for themselves</small></button><button className={mode==='group'?'choice selected':'choice'} onClick={()=>setMode('group')}><b>👥 Group game</b><small>Teams of up to 5 players</small></button></div>
    <div className="choice-title">CHOOSE YOUR FLAG CARD</div><div className="choices"><button className={cardType==='single'?'choice selected':'choice'} onClick={()=>setCardType('single')}><b>🏳️ Single flag</b><small>Flag only — no hint</small></button><button className={cardType==='double'?'choice selected':'choice'} onClick={()=>setCardType('double')}><b>🃏 Double flag</b><small>Flag plus a helpful clue</small></button></div>
    <div className="choice-title">CHOOSE COUNTRY CATEGORY</div><div className="choices">{CATEGORIES.map(c=><button key={c} className={category===c?'choice selected':'choice'} onClick={()=>setCategory(c)}><b>{c==='World Mix'?'🌐 ': '🗺️ '}{c}</b><small>{c==='World Mix'?'Countries from every continent':'Flags from this continent'}</small></button>)}</div>
    <button className="main-button" disabled={!ready||!name.trim()||busy} onClick={create}>CREATE A GAME ROOM <span>↗</span></button>
    <div className="or">OR JOIN AN EXISTING ROOM</div><div className="join"><input value={code} onChange={e=>setCode(e.target.value.toUpperCase())} placeholder="6-CHARACTER ROOM CODE" maxLength={6}/><button disabled={!ready||!name.trim()||code.length!==6||busy} onClick={join}>JOIN</button></div>{!ready&&<div className="note">Connecting securely to the game…</div>}{error&&<div className="error">{error}</div>}
  </div><div className="facts"><span>⏱ 20 SECONDS</span><span>🟩 EARN GREEN CARDS</span><span>👥 2–20 PLAYERS</span><span>🔟 10 TURNS</span></div></section><footer>
  FUN WITH FLAGS <span>•</span> LEARN THE WORLD, ONE FLAG AT A TIME
  <br />
  © 2026 SPOTLITE GAMES
</footer></main>;

  const host = state.isHost || state.players.some(p => p.isHost && p.isYou);
  const teamLabel = state.mode === 'group' ? `TEAM ${state.activeTeam || ''}` : state.activeName;
  return <main className="app game"> <style>{`
  .champion-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(5, 15, 30, 0.78);
    overflow: hidden;
    animation: championFade 0.4s ease;
  }

  .champion-modal {
    position: relative;
    z-index: 2;
    width: min(90%, 480px);
    padding: 35px 25px;
    text-align: center;
    border-radius: 24px;
    background: linear-gradient(145deg, #ffffff, #e8fff0);
    box-shadow: 0 20px 70px rgba(0,0,0,0.4);
    animation: championPop 0.6s ease;
  }

  .champion-kicker {
    color: #16834a;
    font-weight: 900;
    letter-spacing: 3px;
    font-size: 13px;
  }

  .champion-trophy {
    font-size: 75px;
    margin: 12px 0;
    animation: trophyBounce 1s infinite alternate;
  }

  .champion-modal h2 {
    color: #16834a;
    font-size: 27px;
    margin: 5px 0;
  }

  .champion-modal h1 {
    color: #102d20;
    font-size: clamp(25px, 6vw, 38px);
    margin: 12px 0;
    overflow-wrap: anywhere;
  }

  .champion-modal p {
    color: #42564a;
    font-weight: 600;
  }

  .champion-tag {
    display: inline-block;
    background: #16834a;
    color: white;
    padding: 10px 20px;
    border-radius: 30px;
    font-weight: 900;
    margin-top: 12px;
  }

  .confetti-piece {
    position: absolute;
    top: -20px;
    width: 10px;
    height: 16px;
    animation: confettiFall 3s linear infinite;
  }

  @keyframes confettiFall {
    to {
      transform: translateY(110vh) rotate(900deg);
    }
  }

  @keyframes championFade {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @keyframes championPop {
    from { transform: scale(0.5); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
  }

  @keyframes trophyBounce {
    from { transform: translateY(0) rotate(-8deg); }
    to { transform: translateY(-12px) rotate(8deg); }
  }
  
.post-game-actions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 25px;
}

.next-game-button,
.leave-game-button {
  width: 100%;
  padding: 16px;
  border: none;
  border-radius: 12px;
  font-weight: 900;
  font-size: 14px;
  cursor: pointer;
  transition: 0.2s ease;
}

.next-game-button {
  background: #16834a;
  color: white;
}

.next-game-button:hover {
  background: #106638;
}

.leave-game-button {
  background: #172b45;
  color: white;
}

.leave-game-button:hover {
  background: #263f60;
}

.next-game-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.post-game-note {
  font-size: 13px;
  color: #64748b;
}

`}</style><header>
  <div className="logo">
    🌍 <b>FUN WITH FLAGS</b>
    <small style={{display:'block', marginLeft:'38px', fontSize:'11px', letterSpacing:'3px', fontWeight:'800', color:'#16834a'}}>
      SPOTLITE GAMES
    </small>
  </div>
  <span className="room">ROOM CODE <b>{state.code}</b></span>
</header>
    <div className="game-head"><div><div className="kicker">ROUND {state.currentRound} OF {state.totalRounds}</div><h2>Flag <i>challenge</i></h2><div className="lobby-meta">{state.mode.toUpperCase()} MODE · {state.cardType.toUpperCase()} CARDS · {state.category.toUpperCase()}</div></div><button className="invite" onClick={copyCode}>COPY ROOM CODE ↗</button></div>
    {state.phase==='waiting'?<section className="lobby"><h3>Waiting for everyone to join</h3><p>Share this room code with your friends.</p><div className="big-code">{state.code}</div><div className="lobby-meta">{state.mode.toUpperCase()} MODE · {state.cardType.toUpperCase()} FLAG CARDS · {state.category.toUpperCase()}</div><div className="roster">{state.players.map(p=><div className="roster-item" key={p.id}><span className="avatar">{p.name.slice(0,1).toUpperCase()}</span><b>{p.name}</b><small>{state.mode==='group'?`TEAM ${p.team || '—'}`:p.isHost?'HOST':'PLAYER'}</small></div>)}</div>{state.mode==='group'&&<p className="note">Teams are assigned automatically. Maximum 5 players per team; at least 2 teams are needed to start.</p>}{host&&<button className="main-button" disabled={state.players.length<2||(state.mode==='group'&&state.teams.length<2)||busy} onClick={start}>START GAME <span>→</span></button>}</section>:<div className="play-layout">
<section className="challenge">
  <div className="turn-banner">
    🎯 {teamLabel}'S TURN {state.myTurn ? '— YOUR TEAM IS UP!' : '— WATCH CLOSELY'}
  </div>

  {state.phase === 'question' ? (
    <>
      <div className="timer">
        <strong>{state.secondsLeft}</strong>
        <span>SECONDS LEFT</span>
      </div>

      {state.question ? (
        <div className="flag-card">
          <div className="card-top">
            <span>COUNTRY CHALLENGE</span>
            <span>{state.cardType === 'double' ? 'DOUBLE CARD' : 'SINGLE CARD'}</span>
          </div>
          <img
            className="flag-image"
            src={state.question.imageUrl || flagUrl(state.question.code)}
            alt="Identify this national flag"
          />
          {state.cardType === 'double' && state.question.hint && (
            <div className="hint">💡 HINT: {state.question.hint}</div>
          )}
          <div className="question-prompt">
            Which country does this flag belong to?
          </div>
        </div>
      ) : (
        <div className="watching">Loading the next flag…</div>
      )}

      {state.myTurn ? (
        <form className="answer-form" onSubmit={submit}>
          <input
            autoFocus
            value={answer}
            onChange={e => setAnswer(e.target.value)}
            placeholder="Type the country name…"
            disabled={busy}
          />
          <button disabled={!answer.trim() || busy}>
            SUBMIT ANSWER
          </button>
        </form>
      ) : (
        <div className="watching">
          The active player/team is answering. Get ready for your turn!
        </div>
      )}
    </>
  ) : state.phase === 'reveal' ? (
    <div className="reveal-card">
      <div className={state.correct ? 'result good' : 'result bad'}>
        {state.correct ? '🟩 GREEN CARD EARNED!' : 'THE ANSWER IS…'}
      </div>
      {state.question && (
        <img
          src={state.question.imageUrl || flagUrl(state.question.code)}
          className="reveal-flag"
          alt="Revealed country flag"
        />
      )}
      <div className="country-name">
        {state.question?.answer || 'Country revealed'}
      </div>
      <div className="correct-answer">
        {state.lastAnswer ? <>Submitted answer: <b>{state.lastAnswer}</b></> : null}
      </div>
      <p>{state.message || 'The next turn will begin shortly.'}</p>
    </div>
  ) : (
    <div className="winner-card">
      <div className="trophy">🏆</div>
      <h2>Game over!</h2>
      <p>Check the overall champion announcement.</p>
    </div>
  )}
</section>

<aside className="score-panel">
  <div className="score-title">🟩 GREEN CARD SCOREBOARD</div>{scores.map((p,i)=><div className="score-row" key={p.id || p.name}><span className="rank">{i+1}</span><div className="score-person"><b>{state.mode==='individual'?p.name:`TEAM ${p.name}`}</b>{state.mode==='group'&&<small>{(p.members||[]).join(', ')}</small>}</div><strong>{p.score}</strong></div>)}<div className="score-foot">One correct answer = one green card</div><div className="rules"><b>HOW TO PLAY</b><p>1. Study the flag.</p><p>2. Answer within 20 seconds.</p><p>3. Correct answer earns a green card.</p><p>4. Highest score wins!</p></div></aside></div>}
        
	
{/* ROUND CHAMPION CELEBRATION */}
{state.phase === 'reveal' && state.roundChampion?.champion && (
  <div className="champion-overlay">
    {Array.from({ length: 45 }, (_, i) => (
      <i
        key={i}
        className="confetti-piece"
        style={{
          left: `${(i * 37) % 100}%`,
          background: ['#16a34a', '#facc15', '#3b82f6', '#ec4899', '#f97316', '#ffffff'][i % 6],
          animationDelay: `${(i % 9) * 0.15}s`,
          animationDuration: `${2 + (i % 4) * 0.4}s`
        }}
      />
    ))}

    <div className="champion-modal">
      <div className="champion-kicker">
        ROUND {state.currentRound} CHAMPION
      </div>
      <div className="champion-trophy">🏆</div>
      <h2>ROUND CHAMPION!</h2>
      <h1>{state.roundChampion.champion_name}</h1>
      <p>
        {state.mode === 'group'
          ? 'Your team correctly identified the flag!'
          : 'Congratulations on identifying the correct flag!'}
      </p>
      <div className="champion-tag">🟩 GREEN CARD EARNED!</div>
    </div>
  </div>
)}


{/* OVERALL GAME CHAMPION CELEBRATION */}
{state.phase === 'finished' && (
  <div className="champion-overlay">
    {Array.from({ length: 55 }, (_, i) => (
      <i
        key={i}
        className="confetti-piece"
        style={{
          left: `${(i * 37) % 100}%`,
          background: ['#16a34a', '#facc15', '#3b82f6', '#ec4899', '#f97316', '#ffffff'][i % 6],
          animationDelay: `${(i % 9) * 0.15}s`,
          animationDuration: `${2 + (i % 4) * 0.4}s`
        }}
      />
    ))}

    <div className="champion-modal">
      <div className="champion-kicker">
        FUN WITH FLAGS
      </div>

      <div className="champion-trophy">🏆</div>

      <h2>OVERALL GAME CHAMPION!</h2>

      {overallChampions.length > 0 ? (
        <>
          {overallChampions.map(player => (
            <h1 key={player.id || player.name}>
              {state.mode === 'group'
                ? `TEAM ${player.name}`
                : player.name}
            </h1>
          ))}

          <p>
            {overallChampions.length > 1
              ? 'Congratulations! We have a tie!'
              : 'Congratulations! You conquered the world of flags!'}
          </p>

          <div className="champion-tag">
            🟩 FINAL SCORE: {overallChampions[0].score} GREEN CARDS
          </div>
        </>
      ) : (
        <>
          <h1>{state.winner || 'GAME COMPLETED!'}</h1>
          <p>Thank you for playing FUN WITH FLAGS!</p>
        </>
      )}

      <div className="post-game-actions">
        {host && (
          <button
            className="next-game-button"
            disabled={busy}
            onClick={nextGame}
          >
            {busy ? 'STARTING NEXT GAME...' : 'PROCEED TO NEXT GAME →'}
          </button>
        )}

        <button
          className="leave-game-button"
          onClick={leaveArena}
        >
          LEAVE GAME ARENA
        </button>

        {!host && (
          <p className="post-game-note">
            Waiting for the host to start the next game.
          </p>
        )}
      </div>
    </div>
  </div>
)}

{error&&<div className="error">{error}</div>}
<footer>
  <span>FUN WITH FLAGS • ROOM {state.code} • CLOSE THIS TAB TO EXIT</span>
  <br />
  © 2026 SPOTLITE GAMES
</footer>
</main>;}
export default App;
