# ZetaRacer

ZetaRacer is a private multiplayer mental math racer. A correct typed answer advances your car. After two minutes, the player who solved the most problems wins. Equal scores tie.

## Run locally

Use Node.js 22.13 or newer. There are no dependencies to install.

```sh
npm start
```

Open http://localhost:3000. Host a lobby, then give up to three friends the invite link or lobby code. The host starts the race, can run a rematch, and can reopen the lobby for new arrivals after a race. Practice Solo runs the same drill by yourself.

Use **Sign up / Log in** before entering a lobby to race for Z-bucks. Accounts start at zero. The sole winner of a multiplayer race with at least two finishers earns 50 Z-bucks. Guests can still play, and solo practice and ties award zero. Accounts and balances are stored in `data/accounts.sqlite` by default.

## Play with friends over the internet

### Deploy to Render

1. Push this project, including `render.yaml`, to a Git repository that your Render account can access. A private repository is fine.
2. In the Render dashboard, choose **New → Blueprint**, connect the repository, and deploy. The Blueprint provisions one free Node web service and runs the tests before starting it.
3. Open the HTTPS URL shown for the web service. Choose **Host a lobby**, then **Copy invite link**. Friends can open that link from any network and join with a driver name. Start the race once everyone is in.

One server instance holds all active lobbies. On Render's free plan, the first visit after idle may take about a minute, and a server restart clears existing lobbies. See the [Blueprint setup guide](https://render.com/docs/infrastructure-as-code) and [free service limits](https://render.com/docs/free).

The free service also loses its local account database on redeploy or restart. To keep accounts and balances on Render, use a paid web service with a persistent disk mounted at `/var/data` and set `ZETA_ACCOUNT_DB=/var/data/accounts.sqlite` in the service environment. If you manage the service with a Blueprint, configure the paid plan and disk there so later syncs preserve the setup. See [Render persistent disks](https://render.com/docs/disks).

### Share from your Mac for a game night

Start ZetaRacer with `npm start`. In another terminal, run `ngrok http 3000` after installing ngrok and connecting it to your account. Open the HTTPS URL that ngrok prints before hosting the lobby, then copy the invite from that page. Keep both processes running while everyone plays. See [ngrok setup](https://ngrok.com/docs/start).

For another hosting provider, use one Node server instance and run `npm start`. The server uses the provider's `PORT` when set. The proxy needs to stream responses for `/events` without buffering.

## Race rules

- Addition uses two integers from 2 to 100. Subtraction reverses those addition facts.
- Multiplication uses a factor from 2 to 12 and a factor from 2 to 100. Division reverses those multiplication facts.
- Every player sees the same sequence of questions. Type the answer and it counts as soon as all digits match. Use backspace to fix mistakes.
- The server checks answers and controls the countdown, scores, and race deadline.
- Lobbies live in memory. They expire after an hour without game activity and are cleared on server restart. Reloading in the same tab can restore your seat while the lobby exists.

See [Zetamac’s arithmetic drill](https://arithmetic.zetamac.com/) and [Arcademics’ Grand Prix Multiplication](https://www.arcademics.com/games/grand-prix) for the gameplay references.
