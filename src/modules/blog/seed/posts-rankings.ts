import type { BlogPost } from "./types.js";

const D = "2026-12-13";

export const RANKING_POSTS: BlogPost[] = [
  {
    slug: "efootball-elo-rating-explained",
    title: "eFootball ELO Rating Explained: How Your Ranking Is Calculated",
    description: "How the ELO rating works for eFootball players on KickOff Arena: starting rating, how wins and losses change it, and why beating stronger players matters.",
    keywords: ["eFootball ELO", "eFootball ranking", "eFootball rating system", "ELO rating explained", "eFootball ranked matches"],
    category: "Rankings",
    date: D,
    body: `Every competitive player wants a number that shows how good they are. On KickOff Arena that number is your **ELO rating**. This guide explains how eFootball ELO works, why it moves the way it does and how to make it climb.

## What is ELO?

ELO is a rating system first designed for chess and now used across many competitive games. Each player has a rating. When two players meet, the system predicts who should win based on the gap between their ratings. After the match, ratings move according to how the real result compares with that prediction.

## Your starting rating

Everyone starts at **1000 ELO**. From there, only confirmed ranked matches and tournament matches change your rating. Casual friendlies are tracked separately, so you can practise without risking your number.

## How a match changes your rating

The key idea is **expected score**:

- If you beat a player rated much higher than you, you gain a lot of points, because the system did not expect you to win.
- If you beat a player rated much lower, you gain only a few points, because that result was expected.
- Losing to a much stronger player costs you only a little. Losing to a much weaker player costs you more.
- A draw moves points from the higher-rated player to the lower-rated player.

How far ratings move in a single match is controlled by a setting called the **K-factor**. KickOff Arena uses 32 by default, a common choice that lets ratings settle in a reasonable number of games.

### A quick example

Two players are both rated 1000. The system expects each to score 50%. The winner gains about 16 points and the loser drops about 16. If a 1000 player beats a 1200 player, the winner gains about 24 points, because that result was less likely.

## Why ELO is fair

- **You cannot farm weak opponents.** Wins against much lower-rated players are worth very little.
- **Upsets are rewarded.** Beating stronger players is the fastest way up.
- **Results are verified.** A match only counts after your opponent confirms the score or the confirmation window passes, so ratings reflect real results.

## Peak rating and streaks

Your profile shows your current rating, your **peak ELO** and your current and best win streaks. Peak ELO is a great long-term goal: it shows the highest level you have reached.

## How to raise your ELO

1. Play ranked matches regularly. Ratings become accurate with volume.
2. Challenge players slightly above your level.
3. Avoid playing when tired or tilted. Losing streaks are expensive.
4. Enter tournaments. Confirmed tournament matches count too.
5. Fix your weaknesses with our [defending](/blog/efootball-defending-tips) and [attacking](/blog/efootball-attacking-tips) guides.

> See where you stand on the [eFootball leaderboard](/leaderboard) and read [how to climb it](/blog/how-to-climb-efootball-leaderboard-india).`,
    faq: [
      { q: "What ELO do new players start with?", a: "Every player starts at 1000 ELO." },
      { q: "Do casual matches change my ELO?", a: "No. Only confirmed ranked and tournament matches change your rating. Casual friendlies are tracked separately." },
      { q: "Why did I gain only a few points for a win?", a: "Your opponent was rated well below you, so the win was expected. Beating higher-rated players earns more." },
    ],
  },
  {
    slug: "how-to-climb-efootball-leaderboard-india",
    title: "How to Climb the eFootball Leaderboard in India",
    description: "Practical ways to climb India's eFootball leaderboard: choosing opponents, managing tilt, playing tournaments and improving your rating week by week.",
    keywords: ["eFootball leaderboard India", "eFootball ranking India", "top eFootball players India", "eFootball state ranking"],
    category: "Rankings",
    date: D,
    body: `The [eFootball leaderboard](/leaderboard) on KickOff Arena ranks players across India by ELO rating. You can view it overall, weekly, monthly, by state and among your friends. Here is how to climb it steadily, not just for one lucky week.

## Understand what the leaderboard measures

The overall leaderboard sorts players by ELO rating, which only moves through confirmed ranked and tournament matches. Weekly and monthly views show who is in form right now. State leaderboards show where you rank among players from your own state, which is often the most motivating place to start.

If you are new to ratings, read [how eFootball ELO works](/blog/efootball-elo-rating-explained) first.

## 1. Play enough matches

Ratings need volume to become accurate. A player with five matches can sit far from their true level. Aim for a steady number of ranked games every week rather than huge sessions once a month.

## 2. Pick the right opponents

Beating players rated above you earns the most points. Use the [player directory](/players) to find active players around or slightly above your rating. Playing only much weaker opponents wastes time, because each win is worth very little.

## 3. Stop when you are on tilt

Two losses in a row and you feel angry? Stop. Tilted players rush passes, mistime tackles and lose more points. Come back tomorrow.

## 4. Enter tournaments

Confirmed tournament matches count towards your rating, and tournaments put you against motivated opponents. A deep tournament run can move you up the leaderboard quickly. Browse [open tournaments](/tournaments).

## 5. Fix your biggest weakness

Watch your own losses. Most players lose the same way again and again: through balls behind the defence, late goals or poor finishing. Target that one problem:

- Conceding too much? Read [eFootball defending tips](/blog/efootball-defending-tips).
- Not scoring enough? Read [eFootball attacking tips](/blog/efootball-attacking-tips).
- Struggling with shape? Read [the best formations for competitive play](/blog/best-efootball-formations-competitive).

## 6. Report results properly

A match only counts once it is confirmed. Submit your result straight after the game and confirm your opponent's submissions quickly. Unconfirmed results auto-confirm after the confirmation window, but it is better to confirm them yourself.

## 7. Track your progress

Your profile shows your current ELO, peak ELO, win rate and streaks. Set a realistic goal, such as plus 100 rating this month or top 50 in your state, and check your progress every week.

## Reaching the top

The top of the leaderboard belongs to players who are consistent, not just talented. Play regularly, choose challenging opponents, protect your mindset and keep learning.

> Check your current position on the [leaderboard](/leaderboard), then find your next opponent in the [player directory](/players).`,
  },
  {
    slug: "how-to-find-efootball-opponents-online",
    title: "How to Find eFootball Opponents Online (Real Players, Fair Matches)",
    description: "Tired of random matchmaking? How to find eFootball opponents online in India for friend matches, ranked games and practice at your level.",
    keywords: ["find eFootball opponents", "eFootball opponent finder", "eFootball players online", "eFootball match with friends", "eFootball matchmaking India"],
    category: "Community",
    date: D,
    body: `Finding a good opponent is harder than it should be. Random online matchmaking gives you strangers who quit at 2-0, and your friends are never online at the same time. This guide shows how to **find eFootball opponents online** who actually want a proper game.

## Why random matchmaking is not enough

- You cannot choose an opponent's level.
- There is no record of the result beyond the game itself.
- Nothing stops an opponent quitting the moment they go behind.

A community platform solves these problems by adding profiles, ratings and verified results to the matches you already play in eFootball.

## Option 1: Open a match room

On KickOff Arena you can open a **match room**: choose ranked or casual, set your platform and wait for someone to join. When a player joins, you both see each other's eFootball IDs, add each other in the game and play. Read the full [match room guide](/blog/efootball-friend-match-rooms-guide).

## Option 2: Join an open room

Browse the open rooms and join one that matches your platform and the type of game you want. This is the fastest way to get a match at any time of day.

## Option 3: Search the player directory

The [player directory](/players) lets you search by username, state and platform, and sort by rating. Find players near your level, follow them and send a friend request. When they are online, invite them to a room.

## Option 4: Enter a tournament

A [tournament](/tournaments) guarantees opponents: the bracket tells you exactly who you play and by when.

## Choosing the right opponent

- **Same platform:** unless crossplay is part of the plan.
- **Similar rating:** close games teach you the most.
- **Same region:** players in the same part of India often have a better connection between them.
- **Good reputation:** players with many confirmed matches are usually reliable.

## Etiquette that gets you rematches

1. Agree on match settings before kick-off.
2. Do not quit when you are losing.
3. Submit or confirm the result straight after the match.
4. Say "good game", win or lose.

## Make every match count

Choose **ranked** when you want your rating to move and **casual** when you want to practise freely. Casual games are tracked separately, so you can experiment without risk.

> [Create your free account](/register), then open a room or browse the [player directory](/players) to find your next opponent.`,
  },
  {
    slug: "efootball-friend-match-rooms-guide",
    title: "eFootball Friend Match Rooms: How to Play Anyone, Anytime",
    description: "How eFootball match rooms work on KickOff Arena: create or join a room, share eFootball IDs, play a friend match and record a verified result.",
    keywords: ["eFootball friend match", "eFootball room match", "eFootball match room", "play eFootball with friends online", "eFootball 1v1 friend match"],
    category: "Guides",
    date: D,
    body: `eFootball lets you play friends directly, but first you need someone to play and a way to record what happened. **Match rooms** on KickOff Arena solve both problems. This guide explains how they work from start to finish.

## What is a match room?

A match room is a lobby on KickOff Arena where two players meet before playing a friend match inside eFootball. The room shows each player's eFootball ID and platform, and once the match is over it is where the result gets recorded and verified.

## Creating a room

1. Sign in and open **Rooms**.
2. Choose **ranked** (your ELO moves) or **casual** (practice, tracked separately).
3. Set your platform, so only compatible players join.
4. Add an optional description, for example "Quick game, no extra time".
5. Publish the room and wait for a player to join, or invite a friend directly.

## Joining a room

Browse the open rooms and pick one that matches your platform and the type of game you want. Once you join, you can see your opponent's eFootball ID.

## Playing the match

- Add your opponent as a friend inside eFootball using the ID shown in the room.
- Start a friend match with the agreed settings.
- Play the full match. Quitting early is bad etiquette and the result still counts.
- **Take a screenshot of the final score** before leaving the result screen.

## Recording the result

After the match, one player submits the score in the room. The other player confirms it. If nobody responds, the result auto-confirms after the confirmation window, which is 24 hours by default.

If the scores do not match, the result becomes a **dispute**. Both players upload screenshot evidence and an admin reviews it. Learn more in our guide to [verified results and fair play](/blog/efootball-fair-play-verified-results-disputes).

## Ranked or casual?

| | Ranked | Casual |
|---|---|---|
| Changes your ELO | Yes | No |
| Counts on leaderboard | Yes | No |
| Tracked on profile | Yes | Yes, separately |
| Best for | Climbing | Practice and fun |

## Tips for better room matches

- Write clear settings in the description so there are no arguments later.
- Choose opponents near your rating for the closest games.
- Be quick to confirm results. Reliable players get more rematches.

> Ready to play? [Create your account](/register), open a room and find your next opponent in minutes.`,
  },
  {
    slug: "efootball-fair-play-verified-results-disputes",
    title: "Fair Play in eFootball: Verified Results, Screenshots and Disputes",
    description: "How verified results work on KickOff Arena: score submission, opponent confirmation, auto-confirm, screenshot evidence and how eFootball disputes are resolved.",
    keywords: ["eFootball fair play", "eFootball result dispute", "eFootball match verification", "eFootball tournament screenshot proof", "verified results"],
    category: "Guides",
    date: D,
    body: `A ranking or a tournament is only as trustworthy as its results. KickOff Arena is built around **verified results**: every score is confirmed by both players or reviewed by a person. Here is how it works and how to protect yourself.

## We do not read data from the game

eFootball does not share match data with community platforms, so KickOff Arena never pretends to read results automatically. Instead, the players who were in the match report it, and the system makes sure both agree.

## How a result is verified

1. **Submit:** after the match, one player submits the final score.
2. **Confirm:** the opponent confirms the score is correct.
3. **Auto-confirm:** if the opponent does not respond, the result confirms automatically after the confirmation window, which is 24 hours by default.
4. **Dispute:** if the opponent says the score is wrong, the result is frozen and goes to review.

Only confirmed results change ELO ratings, leaderboards and tournament brackets.

## How disputes are resolved

When a result is disputed, both players upload **screenshot evidence**. In a tournament, the organizer or a platform admin reviews it; for other matches, an admin does. They look at the evidence and set the correct result. Every resolution is recorded in an audit log, so decisions are traceable.

## How to protect yourself

- **Always take a screenshot of the final score.** It is the single most important habit in competitive eFootball.
- If possible, capture the screen that shows both team names and the score together.
- Keep the screenshot until the result is confirmed.
- Confirm or dispute your opponent's submission quickly.
- Keep match chat respectful. It may be read during a review.

## What counts as unfair play?

- Submitting a false score.
- Repeatedly disputing correct results.
- Deliberately disconnecting to avoid a loss.
- Using another person's account.

Organizers and admins can act on repeated unfair behaviour, and accounts can be suspended.

## Why verification matters for you

Because every result is checked, your rating means something. When you climb the [leaderboard](/leaderboard), everyone knows you earned it. When you win a [tournament](/tournaments), the bracket shows exactly how.

> Read the full rules on our [About & fair play](/about) page.`,
    faq: [
      { q: "What happens if my opponent does not confirm the result?", a: "The result confirms automatically after the confirmation window, which is 24 hours by default." },
      { q: "What evidence should I keep?", a: "A screenshot of the final score screen. Keep it until the result is confirmed." },
      { q: "Who decides a dispute?", a: "The tournament organizer or a platform admin reviews screenshots from both players and sets the result. Every decision is logged." },
    ],
  },
  {
    slug: "how-to-find-your-efootball-id",
    title: "How to Find Your eFootball ID and Share It Safely",
    description: "What your eFootball ID is, the ABCD-123-456-789 format, where to find it in the game and how to add it to your KickOff Arena profile so opponents can find you.",
    keywords: ["eFootball ID", "eFootball user ID", "find eFootball ID", "eFootball friend ID", "eFootball player ID"],
    category: "Guides",
    date: D,
    body: `Your **eFootball ID** is how other players find you inside the game. Tournament organizers and opponents need it to add you for a friend match, so it is the most important field on your KickOff Arena profile.

## What does an eFootball ID look like?

An eFootball user ID has four letters followed by three groups of three digits, for example **ABCD-123-456-789**. KickOff Arena checks this format when you save your profile, and the dashes are added automatically as you type.

## Where to find your ID in eFootball

Your user ID is shown on your profile or user information screen inside eFootball. The exact location can change between game updates, so if you cannot find it, look for your profile or user info section in the game's menus. Copy it exactly, letters and digits included.

## Adding your ID to KickOff Arena

1. Sign in and open **Edit profile**.
2. Type your ID into the **eFootball ID** field. You can type it without dashes, as in abcd123456789, and it is formatted for you.
3. Choose your platform and save.

Your ID now appears on match rooms and tournament matches, so opponents can add you straight away.

## Is it safe to share my eFootball ID?

Your eFootball ID is designed to be shared with other players. It lets people send friend requests, but it is not a password and does not give anyone access to your account. That said:

- **Never share your account password** or the login details of the platform account linked to eFootball.
- Do not share one-time codes from your email or phone with anyone, including people claiming to be admins.
- KickOff Arena staff will never ask for your game password.

## Common problems

- **"eFootball ID must look like ABCD-123-456-789".** Check you have exactly four letters and nine digits.
- **Opponent cannot find me.** Make sure the ID on your profile matches the one in the game, and that you both play on compatible platforms.
- **Changed account?** Update your profile so organizers have your current ID.

> Add your ID in a minute: [create your free account](/register) and complete your profile, then find an opponent in the [player directory](/players).`,
  },
];
