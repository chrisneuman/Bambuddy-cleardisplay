# Bambuddy clear display

A touch display to keep beside your 3D printers. It shows what [Bambuddy](https://github.com/maziggy/bambuddy) knows about each one, with a big button to say the plate is clear so the next job can start.

It's a small web page served from its own container, made for an Android photo frame (1280×800), and works in any recent browser. It isn't part of the Bambuddy project.

## What it does

- **Plate is clear:** hold the button for 0.75 seconds. It shows which job is next. The server checks that the printer is still waiting before telling Bambuddy.
- **Good or bad print:** rate the print as you take it off the plate.
- **Filament to load:** what the next job is waiting for, with its color.
- **Seen from across the room:** the screen turns green when a plate needs clearing and yellow when a printer needs help, with an optional chime.
- **Each printer:** camera picture, progress, finish time, temperatures, loaded filament and the queue.
- **Dark by default:** a button at the bottom switches this screen to light.
- **Night mode:** dims, then goes nearly black. The first touch only wakes the screen.

## Before you start

1. In Bambuddy, turn on **Require plate-clear confirmation**. Without it, printers never wait and the button never shows.
2. Under **Settings → API Keys**, create a key for this display:

   | Permission | Used for |
   | --- | --- |
   | Read Status | Everything on the screen, including pictures |
   | Control Printer | Marking a plate clear |
   | Manage Archives | Rating prints (optional) |

## Portainer (stack from this repo)

1. Go to **Stacks › Add stack** and choose **Repository**.
   - **Repository URL:** `https://github.com/chrisneuman/Bambuddy-cleardisplay`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** `docker-compose.yml`
2. Under **Environment variables**, add:

   | Name | Value |
   | --- | --- |
   | `BAMBUDDY_URL` | Bambuddy's address and port, e.g. `http://192.168.1.50:8000`. Not `localhost`, which would mean this container. |
   | `BAMBUDDY_API_KEY` | the key from above |
   | `PORT` | only if 8098 is taken on the host |
   | `NIGHT` | only to change the dim, dark and wake times (`21:00,23:00,06:00`), or `off` |

3. Click **Deploy the stack**, then open `http://<docker-host>:8098`.

Optionally turn on **GitOps updates**, so merging to `main` rebuilds the display.

## Docker Compose

```sh
cp .env.example .env   # then fill it in
docker compose up -d --build
```

## Try it with sample printers

Needs Node 22 or newer. There's nothing to install.

```sh
npm run demo           # then open http://localhost:8080
npm test
```

`DEMO=paused npm start` shows a printer with a problem, and `DEMO=nocamera npm start` a setup without pictures.

## Security

- **There's no login.** Anyone who can open the page can mark a plate clear or rate a print, so keep it on your home network and don't expose it to the internet.
- The API key stays on the server and is never sent to the display. It goes to Bambuddy in the `X-API-Key` header, so over plain HTTP it can be read on your network.
- The display can only do those two things. It has no way to start, stop or pause a print. Marking a plate clear can let Bambuddy start the next queued job.

## If something's wrong

| On screen | What to check |
| --- | --- |
| No answer from Bambuddy | `BAMBUDDY_URL`, and that Bambuddy is running |
| Bambuddy refused the API key | `BAMBUDDY_API_KEY`, and that the key is enabled |
| The API key needs the … permission | Add that permission to the key in Bambuddy |
| No clear button after a print | **Require plate-clear confirmation** in Bambuddy |

The container's log says more.

## Fonts

Figtree and Bricolage Grotesque, under the SIL Open Font License. See `public/fonts/`.
