# FUN WITH FLAGS — Supabase multiplayer version

React + Vite frontend for the Supabase-backed FUN WITH FLAGS game. Vercel hosts the frontend; Supabase handles anonymous sign-in, PostgreSQL game state, and RPC game actions. No Express, Socket.IO server, or Render service is required.

## 1. Configure Supabase locally

1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env`.
3. In your Supabase project, open **Project Settings → API** and copy the Project URL and Publishable key into `.env`:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
```

Only use the publishable key in the browser. **Never put a service-role/secret key in this project or in Vercel frontend variables.**

## 2. Run the project

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. Use two different browser profiles/devices to test creating and joining a room.

## 3. Deploy to Vercel

1. Push this project folder to a GitHub repository.
2. Import that repository in Vercel.
3. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` under Vercel → Project Settings → Environment Variables.
4. Deploy. Vercel detects Vite automatically; build command is `npm run build`, output directory is `dist`.

## Game behaviour

- 2–20 players; anonymous sign-in; room code + display name.
- Individual or group play; group teams are assigned by Supabase (A–D, maximum five each).
- Single or double flag cards; seven category choices.
- Ten total turns per room; 20 seconds per turn.
- One submission per active player/team turn; correct answer awards one green card.
- The host client polls `get_game_state` and advances after reveal/timeout. Other clients poll for state updates.

## Supabase RPC contract used by the frontend

- `create_game_room(p_display_name, p_game_mode, p_card_type, p_category)`
- `join_game_room(p_room_code, p_display_name)`
- `start_game(p_room_code)`
- `submit_game_answer(p_room_code, p_submitted_answer)`
- `advance_game_turn(p_room_code)`
- `get_game_state(p_room_code)`

The SQL functions must be installed in the Supabase project and executable by the `authenticated` role. Anonymous Auth users operate as authenticated database users after signing in anonymously.

## Important test note

This source has been migrated from Socket.IO to Supabase RPC and the frontend production build should be verified after installing dependencies. The project has not been connected to your live Supabase credentials from this workspace. Before public launch, run a two-device test covering create/join, host start, correct and incorrect answers, timeout, group turn rotation, scoring, and final turn. Country answer aliases and reconnection/room recovery are later hardening tasks.

## Known limitation before a public test

The current database functions do not include a safe `leave_game_room` action. The game screen therefore instructs players to close the tab to exit rather than pretending that their database membership has been deleted. A proper leave/reconnect workflow should be added before wider release.
