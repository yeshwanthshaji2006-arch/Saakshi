<div align="center">

# 🗣️ Saakshi · साक्षी · சாட்சி

### Her work, witnessed. Her voice, heard.

**No internet. No app. No reading. One phone call, even from a basic keypad mobile. 📞**

[![Live app](https://img.shields.io/badge/Live%20app-saakshi--app.vercel.app-F59E0B?style=for-the-badge&logo=vercel&logoColor=white)](https://saakshi-app.vercel.app)
[![Demo video](https://img.shields.io/badge/Demo%20video-YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=IVybXdK6xyM)

![Docker](https://img.shields.io/badge/docker%20compose%20up-ready-2496ED?logo=docker&logoColor=white)
![No keys needed](https://img.shields.io/badge/keys-not%20needed%20to%20start-2E7D32)
![Node.js](https://img.shields.io/badge/Node.js-20.12+-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-hash%20chain-4169E1?logo=postgresql&logoColor=white)
![Twilio](https://img.shields.io/badge/Twilio-real%20calls-F22F46?logo=twilio&logoColor=white)
![Languages](https://img.shields.io/badge/हिंदी%20·%20தமிழ்%20·%20English-voice-1E1D4F)

</div>

---

> **Saakshi** (*witness*) is a voice work record for India's household workers: cooks, cleaners, nannies and caregivers.
> A worker **says** what she did. Saakshi **reads it back**. Her employer **confirms by voice**, and **silence never counts as yes**.
> Both see the same pay. Every entry is **SHA-256 chained**, and she can share a **signed certificate** anyone can check by QR.

<div align="center">

| 📞 One call | 🔁 Read-back | ✅ Employer says yes | 💰 Pay worked out | 🔒 Tamper-evident | 📜 QR certificate | 🤫 Hidden help |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |

</div>

## 📑 Contents

[The problem](#-the-problem) · [The solution](#-the-solution-one-daily-call) · [Launch plan](#-launch-plan-dependencies-and-risks) · [How to run](#-how-to-run) · [Demo for judges](#-demo-walkthrough-for-judges) · [Architecture](#️-architecture) · [Environment variables](#️-environment-variables) · [Privacy](#-privacy-design) · [Real vs simulated](#-whats-real-vs-simulated) · [Next steps](#-next-steps)

## 📸 Screenshots

![Monthly record: days worked, leave, advance and the amount due](docs/record.png)

| Call | Conversation | Employer | Certificate check |
| --- | --- | --- | --- |
| ![Call screen with a large call button](docs/home.png) | ![A call shown as chat bubbles](docs/call.png) | ![Employer screen with Yes and No buttons](docs/employer.png) | ![A certificate shown as verified](docs/verify.png) |

*These screenshots use the made-up demo data.*

## 😟 The problem

- Worldwide, **66.5 million domestic workers (83.1%) are in informal employment** ([ILO, 2025](https://www.ilo.org/node/747726)). In one analysis of urban women domestic workers in India, **96% had no written contract** and **88.3% had no paid leave** ([ICRW annex](https://www.icrw.org/wp-content/uploads/2022/02/ICRW_annex_final.pdf)).
- A worker like Sunita, a cook in Pune, works in two or three homes. She has **no proof** of the days she worked, her leave, her advances or the pay she is owed. A dispute is her word against the employer's.
- Many workers have **a keypad phone**, little data and difficulty reading. Text-based apps do not work for first-time users with low literacy ([Microsoft Research](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf)).
- If she is unsafe at work, she often has **no private way to ask for help**, because someone may be listening or checking her phone.

## 💡 The solution: one daily call

| Step | What happens |
| --- | --- |
| 1. Missed call | The worker gives a missed call. Saakshi rings her back, so she pays nothing. |
| 2. Speak | She says her work: *"Cooking, two hours, today, at Mrs Joshi's."* Saakshi asks only for what is missing. |
| 3. Read-back | Saakshi reads it back. She says **yes** to save it or **no** to change it. On a phone she can also press **1 for yes** or **2 for no**. |
| 4. Employer confirms | Only if she agrees, the employer hears a short summary and says yes or no. **Silence is never a yes.** |
| 5. Pay worked out | Plain code (never AI) works out days, paid leave, advances and the **amount due**. |
| 6. Tamper-evident record | Every change is added to a **SHA-256 hash chain**. The built-in tamper test shows an edited amount being caught at that exact record. |
| 7. Work certificate | For a new job or a rental: signed with **Ed25519**, checkable by **QR code**, valid for 90 days, cancellable. It never shows pay, hours, private entries or spoken words. |
| 8. Private support (practice) | She can set her own sentence, e.g. *"I will clean the steel boxes tomorrow."* Saakshi only asks *"Same time tomorrow as well?"* To anyone nearby it sounds like work. |
| 9. Two-day check-in | If nothing is recorded for two days, Saakshi makes an ordinary call to check in. |

**Who it is for:** domestic workers first; employers who want a fair record with no app; domestic workers' groups and NGOs who help settle disputes; new employers and landlords who want proof of work they can check.

## 🚀 Launch plan, dependencies and risks

| Area | Plan |
| --- | --- |
| Phone number | Move from the US Twilio demo number to an Indian toll-free or missed-call number (Exotel or Knowlarity, after KYC), so workers on prepaid SIMs can reach it. |
| Pilot | Test with 5–10 workers and 5 employers through a domestic workers' group, then one city. |
| Speech | Sarvam AI for Indian languages, with the browser as a fallback. Every entry is read back before saving. Record 50+ real entries to measure errors. |
| Employers refusing | Entries start private and stay visible as waiting or disputed. Nothing is silently dropped. |
| Private support | Practice only today. Build it with trained counsellors and worker groups, or remove it. |
| Cost | Free for workers. Calls paid by employers, agencies, NGOs or CSR grants. |

## 🐳 How to run

You need Docker with Compose 2.24 or newer. **You do not need any keys or a `.env` file.**

```bash
docker compose up --build
```

Open **http://localhost:3000**. This starts the app and its Postgres database, waits until the database is ready, and creates the tables. Data is kept when you stop and start it. To check that it is running, open http://localhost:3000/healthz. To delete all data **and the security keys** for good, use `docker compose down -v`.

Without Docker (Node.js 20.12 or newer): run `npm ci`, then `npm start`. This saves data as files, unless you set `DATABASE_URL`. Run the tests with `npm test`.

## 🎬 Demo walkthrough for judges

Tap **Demo** on any main screen. You get your own made-up people, so you cannot see or change anyone else's data. Loading the demo signs you out of any account you are using.

1. **Load demo data.** You become **Sunita**, a cook in Pune. Her record for last month with **Mrs Joshi** opens: ₹7,500 for 26 days, with 24 worked, 2 paid leave and a ₹1,000 advance. **₹6,500 is due.** The badge says **Tamper-proof ✅ verified**.
2. **Tamper test.** One old amount is changed in memory only. The check turns ❌ and names the changed record. The saved record is still verified.
3. **Create work certificate.** Close the panel and scroll down. Check exactly what will be shared, then say or tap **Yes**. Open the certificate, then scan its QR code or open the check page. It should say **Verified ✅**. The certificate is clearly marked as demo data.
4. **Simulate 2 silent days.** In the panel, this moves the clock forward for the real two-day rule, without changing any data. Saakshi then rings. Answer, say *yes*, and describe some work, such as *"I did the laundry at Sharma for one hour"*. Save it, then say *yes* to share it.
5. **View as Mrs Sharma.** Her inbox has the demo entry and the one you just shared. Answer by voice, or use the **Yes** and **No** buttons. The record shows that a button reply was not spoken. View as Sunita again to see one waiting entry and one disputed entry, plus the replies you gave.
6. **Try private support (practice only).** View as Sunita and make a call. Say your work, then the sentence shown in the panel. Answer *yes* to the reserved question.
7. **Privacy check.** This builds the employer, history and certificate views and searches them for Sunita's private support data. It should say **No private support data found ✅**.
8. **Reset demo** starts again, and **Leave the demo** deletes your copy. Older copies are deleted when someone loads the demo after they are a day old.

To try live ringing on two devices, follow **Try it with two people** below. Set `DEMO_MODE=false` to remove the demo button and its routes.

<details>
<summary><b>☁️ Host it on Vercel (optional)</b></summary>

Vercel has no permanent disk, so Saakshi uses Postgres there too. On Vercel, `api/index.js` starts the app. `server/db.js` connects it to the database, as it does in Docker. Each action saves all its changes together, one action at a time across every server. Postgres also carries live messages between servers. Calls in progress and private support data are encrypted before they are saved.

Before publishing, connect a Postgres database, such as Neon, in the same region (`sin1`, Singapore). Then add these settings to Vercel:

| Setting | What to use |
| --- | --- |
| `DATABASE_URL` and `DATABASE_URL_UNPOOLED` | Neon adds these. Live messages need the second one |
| `SUPPORT_KEY` | A long random value. If it is lost or changed, saved support data and calls in progress cannot be opened |
| `CERTIFICATE_KEY` | An Ed25519 private key in PEM format, encoded as base64. If it changes, existing certificates will no longer be valid |
| `COUNSELLOR_CODE` | A long random access code for the practice desk |
| `SARVAM_API_KEY` | Optional |
| `SPEECH_DAILY_LIMIT` | Optional. The most Sarvam AI requests allowed in 24 hours, for everyone together. The default is 500 with a database, and no limit without one |

Live screens reconnect about every 5 minutes, because Vercel limits how long a request can run. No host can promise to be always online, and free plans have usage limits. Real phone calls work here too. They also need the Twilio settings below.

</details>

## 👥 Try it with two people

**Use Chrome, allow the microphone, and stay online.** Chrome's speech recognition uses an online service.

**On one computer:** use a normal Chrome window for the worker, and an Incognito window for the employer. Each window stays signed in to its own account.

**On two phones:** use a public `https` address and set it as `PUBLIC_BASE_URL`. Phones block the microphone on `http` addresses such as `http://192.168.1.5:3000`, so you could only type there.

1. **Worker:** choose a language, then **Get started** and **Worker**. Enter a name, phone number and 6-digit PIN.
2. **Worker:** tap **Add a home**. Use the mic to say the name you call it, such as "Joshi ji". Saakshi then shows an invite link, code and QR code.
3. **Employer:** open the invite link in the other window, create an account and tap **Join**.
4. **Worker:** go to **Homes**, then **Agree terms**. Enter the monthly pay, agreed days and paid leave days. **Employer:** tap **Listen and answer**, then say *haan*.
5. **Worker:** go to **Call** and tap **Missed call**. Answer when it rings, and say *"खाना बनाया, डेढ़ घंटा"*. Say *haan* when Saakshi reads it back, then *haan* again to ask the employer.
6. **Employer:** the screen rings. Tap **Answer**, listen, and say *haan*. If you say *nahi*, Saakshi asks what is wrong.
7. **Worker:** Saakshi reads out the reply straight away. Go to **Record** to see the pay, calendar and full history. With pay of ₹7,800 for 26 days, one confirmed day adds ₹300.
8. **Worker:** tap **Make a certificate**, check what will be shown, and say *haan*. Open the certificate and follow its QR code to the check page. You can cancel it under **Me**.

**Typing is the backup.** A text box appears after two failed tries, or straight away if voice is not available. You can also tap **Type instead**. The record shows whether an employer's reply was spoken, or typed or tapped.

<details>
<summary><b>🎙️ If voice does not work</b></summary>

Open **Voice check** (`/mic.html`). It uses the same voice code as a call. It shows the microphone in use, its live level, your words as they arrive, the time of each step, and a clear message if something goes wrong.

| Message | What to do |
| --- | --- |
| The microphone is blocked | Click the icon to the left of the web address, allow the microphone, then reload. Incognito windows ask separately |
| No sound from your microphone | Choose the right microphone in Chrome (`chrome://settings/content/microphone`) or your device settings, and check that it is not muted |
| The speech service could not be reached | Check your internet, VPN or firewall. Chrome's speech recognition works online |
| Voice does not work in this browser | Use Google Chrome, not the browser inside VS Code |

- **If the bar moves but no words appear:** tap **Hear my mic**. If your voice sounds quiet or broken, try another microphone. If it sounds clear, check that you are speaking the chosen language. If that does not help, turn on AI recognition. Saakshi also tries Chrome's normal microphone connection by itself after about 4 seconds.
- **Wait for "Speak now".** Saakshi does not listen while it is talking. To speak sooner, tap the mic.
- **Pauses are fine.** Saakshi waits about 1.4 seconds after the last new word, or 1.2 seconds for a yes or no.
- **If both windows are on one computer, use headphones.** Otherwise, one window may hear the other.

</details>

<details>
<summary><b>🤖 Turn on AI speech recognition (optional)</b></summary>

Sarvam AI is built for Indian languages. It may understand Hindi, Tamil and mixed speech better than Chrome, but it can still make mistakes. Saakshi still reads every entry back before saving it.

1. Create an API key at [dashboard.sarvam.ai](https://dashboard.sarvam.ai). Check your credits and the [current prices](https://www.sarvam.ai/api-pricing). Recognising and speaking both use credits.
2. If you do not have a `.env` file, copy `.env.example` to `.env`. Then add your key after `SARVAM_API_KEY=`, with no spaces or quotes. Never share or commit this file.
3. Restart Saakshi: `npm start`, or `docker compose up -d --force-recreate` with Docker.
4. Sign in, then open **Me** and **Voice check**. **Words are recognised by** should say **Sarvam AI**. Tap **Start speaking** to test it.

On computers, Chrome shows live words while you speak, then Sarvam AI gives the final words. On phones, words appear after you stop. If Sarvam AI fails, Saakshi uses Chrome's words if it has them, or asks the person to repeat. After two failures in a row, it uses only Chrome until the page is reloaded. Saakshi also uses Sarvam AI to speak, including in Tamil.

If your device has no Hindi or Tamil voice, Saakshi shows its words on screen. You can install a voice in your device's language settings, or use Sarvam AI.

</details>

<details>
<summary><b>🔍 See that it really works</b></summary>

- **First page:** type or say any sentence. The live parser shows what it understood and how long it took. Saakshi does not save it.
- **Voice check (`/mic.html`):** shows your words arriving live, with the time of each step.
- **System check (`/check.html`):** runs 14 checks on the real code with two test people. They use a separate temporary folder that is deleted afterwards, so they never mix with real records. The answers are text, so this does not test a microphone.
- **Full history:** open any entry to see each change, its time and the start of its SHA-256 hash.

</details>

<details>
<summary><b>🤫 Private support (practice only)</b></summary>

> **No real help is sent, and no trained counsellor is watching. Do not let anyone at risk rely on this. In an emergency, call 112.**

1. **Worker:** go to **Me**, **Private support**, then **Open settings**. Choose a sentence, callback number and safe time. This is off until you set it up, and every change needs the PIN.
2. Say the sentence during a work call, such as *"I will clean the steel boxes tomorrow"*. Saakshi asks, *"Same time tomorrow as well?"*
3. Say *yes* to save a practice request. Saakshi then says, *"Alright, that will be remembered."* If the answer is no or unclear, it saves no request. The work call then carries on.
4. Open `/desk.html` to see the request arrive live. Use `COUNSELLOR_CODE`, or the code Saakshi shows at startup. With Docker, run `docker compose logs saakshi`.

</details>

## 🏗️ Architecture

```
   Worker's screen                                   Employer's screen
 (or phone, with Twilio)                          (or phone, with Twilio)
          |                    live updates                  |
          +------------------> server/live.js <--------------+
          |                                                  |
          v                                                  v
 +-------------------- server/conversation.js --------------------+
 |                                                                |
 |  1. Check for this worker's private sentence, if they set one  |
 |  2. Understand the work with rules, or AI if a key is set      |
 |  3. Ask only for what is missing, then read it all back        |
 |  4. After a "yes", save the entry as PRIVATE                   |
 |  5. Ask the employer only after another "yes", or if the       |
 |     worker chose to always ask for this home                   |
 |  6. The employer says yes, or explains what is wrong           |
 +----------------------------------------------------------------+
          |                       |                      |
          v                       v                      v
 accounts                one record per worker    private support
 people, homes and       a SHA-256 chain of       encrypted with
 sign-ins                events, never edited     AES-256-GCM
          (saved in Postgres, or as files without a database)
                                  |
                                  v
         views.js (who can see what), pay.js, certificates.js
```

| File | Job |
| --- | --- |
| `server/index.js` | Web server, sign-in checks, request limits and Twilio calls |
| `server/services.js` | Connects everything. The app and the system check both use it |
| `server/conversation.js` | Worker and employer calls, step by step |
| `server/parser.js`, `names.js`, `numbers.js`, `text.js`, `dates.js` | Understand Hindi, Tamil, English and mixed speech without AI. `names.js` matches names by sound, so a home saved as "Joshi" also matches जोशी and ஜோஷி |
| `server/store.js` | Work records, agreed terms and the hash chain |
| `server/accounts.js`, `vault.js` | Accounts, PINs and invites; encryption and signing |
| `server/views.js`, `pay.js`, `certificates.js` | Who can see what, pay, and signed certificates |
| `server/safety.js` | Finds the worker's own sentence with fixed text matching |
| `server/demo.js` | The judges' demo, kept separate from everyone else's data |
| `server/live.js` | Sends live updates using Server-Sent Events |
| `server/db.js`, `api/index.js`, `vercel.json` | Postgres storage and live messages, for Docker and Vercel. The last two files are only for Vercel |
| `server/i18n.js` | Almost every line Saakshi speaks. The private support lines are in `safety.js` |
| `server/phone.js` | Real phone calls: worker, employer, missed calls and check-ins |
| `server/providers.js` | Optional AI, Sarvam AI and Twilio services |
| `public/js/voice.js` | Listening and speaking. On computers, one microphone connection is shared by the recogniser and the level ring, and stays open for the whole call |
| `public/js/` | The app, written in plain JavaScript with no build step |

### 💰 How pay is worked out

```
daily rate = monthly pay / agreed days
earned     = daily rate x (confirmed work days + confirmed paid leave days), up to the monthly pay
balance    = earned - confirmed advances - confirmed payments
```

This is plain code, never AI. At the end of a month, it gives the same answer as taking off a day's pay for each absence. For example, ₹7,500 with all 26 days confirmed and a ₹1,000 advance leaves **₹6,500**, and one absence takes off ₹288. It also works partway through a month. No pay is shown until both people agree the terms, and later changes start the following month.

### 📏 Rules for the record

- **Nothing is guessed.** Saakshi asks for anything missing. If a worker has only one home, it uses that home and still reads it back. It also says if the entry looks like a repeat.
- **Entries start private.** The worker can be asked each time, or choose to always or never ask for confirmation, for each home. Employers cannot see private entries, or that they exist.
- **Silence is never a yes.** Neither is "yes, but…".
- **Nothing is overwritten.** Corrections need a new reply. An employer can dispute an entry they confirmed earlier, and the first reply stays in the history.
- **Past months are closed.** Workers can add or correct entries only in the current month. Employers can still reply to older entries. All dates use Indian time.

## 📚 Research behind the design

| Finding | What Saakshi does |
| --- | --- |
| Worldwide, 66.5 million domestic workers (83.1%) are in informal employment ([ILO, 2025](https://www.ilo.org/node/747726)) | Helps workers build their own record |
| In one analysis of urban women domestic workers, 96% had no written contract and 88.3% had no paid leave ([ICRW annex](https://www.icrw.org/wp-content/uploads/2022/02/ICRW_annex_final.pdf)) | Both people agree pay and paid leave by voice |
| In a study with more than 70 people in India, first-time users with low literacy could not use text-based screens. It recommends pictures, spoken prompts, local languages and simple navigation ([Microsoft Research](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf)) | Asks one spoken question per screen, with icons, number keys and large buttons |
| Guidance for apps used by survivors says settings should protect privacy by default ([Safety Net](https://www.techsafety.org/considerations-app-developers)). It also warns that someone may be checking their device ([Safety Net](https://techsafety.org/blog/2017/8/30/so-you-wanna-build-an-app-safety-first)) | Entries start private. Support settings look the same whether it is on or off, and need the PIN to change |

These findings come from summaries of web search results. **Read the full sources before quoting them in a pitch.** They support the design choices, but they do not prove that Saakshi works. That needs testing with workers and employers.

## ⚙️ Environment variables

Every setting is optional. Copy `.env.example` to `.env` to change them, then restart Saakshi.

| Variable | What it does |
| --- | --- |
| `PUBLIC_BASE_URL` | Your public `https` address. Used in invites and QR codes, and needed for Twilio. |
| `SUPPORT_SIGNAL` | `practice` by default. `off` turns off the private support signal, its settings and the counsellor desk. |
| `COUNSELLOR_CODE` | The counsellor desk's access code. If empty, Saakshi makes one and shows it at startup. |
| `SUPPORT_KEY` | Encrypts private support data. Setting it here keeps the key out of the data folder. If you change or lose it, data already saved cannot be opened. |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | Turn on AI understanding. Only the key is needed. The other two default to `https://api.openai.com/v1` and `gpt-4o-mini`. |
| `SARVAM_API_KEY` | Turns on Sarvam AI speech for signed-in users: `saaras:v4` for listening and `bulbul:v4-flash` for speaking. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | Turn on real phone calls. All three are needed, along with `PUBLIC_BASE_URL` and at least one of the numbers below. |
| `DEMO_WORKER_PHONE`, `DEMO_EMPLOYER_PHONE`, `TWILIO_ALLOWED_NUMBERS` | The only numbers Saakshi may call, such as `+919800000000`. Separate numbers with commas in the last one. Only add people who agreed to be called. |
| `INBOUND_MODE` | What happens when someone rings the Twilio number. `answer` (the default) talks to them straight away. `callback` declines the call and rings them back. |
| `TASKS_SECRET` | Protects the two-day check-in route. Use a random value with at least 16 characters. |
| `DEMO_MODE` | `true` by default. `false` removes the demo button and its routes. |
| `DATABASE_URL` | Uses Postgres instead of files. Docker sets this for you. |
| `PORT`, `DATA_DIR` | The port and data folder when running without Docker. The defaults are 3000 and `data/`. |

If AI understanding fails or takes more than 6 seconds, Saakshi uses its built-in rules. If Sarvam AI fails, it uses browser speech.

<details>
<summary><b>📞 Real phone calls with Twilio (optional)</b></summary>

Calls work on any phone, including a basic keypad phone with no internet. People speak, and can also press **1 for yes**, **2 for no** or **9 to hear the question again**. To answer "nine", say it. Without Twilio, calls happen in the app, as before.

1. Set all the Twilio values, `PUBLIC_BASE_URL`, and at least one phone number that Saakshi may call. Then restart or redeploy Saakshi. The app should show **Phone: Twilio (real calls)**.
2. In Twilio, turn on calls to India under Voice geographic permissions. Trial accounts can call only verified numbers, play a Twilio message first, and may ask the person to press a key.
3. Each phone number needs its own Saakshi account. One number can have both a worker account and an employer account. Keypad phones cannot create an account, so set it up in the app first. Numbers in `DEMO_WORKER_PHONE` and `DEMO_EMPLOYER_PHONE` can be called straight away. Other listed people must first turn on **Saakshi may also call my phone** under **Me**.
4. The worker taps **Call my phone now**. After they share an entry and the call ends, Saakshi calls the employer. So one phone can play both parts. If the worker used the app instead, the employer is called straight away.

- **Entries start private.** Saakshi calls the employer only if the worker also says yes to sharing, or chose to always share.
- **Silence is never a yes.** Saakshi asks once more, then ends the call. If the employer does not answer, the entry keeps waiting. The worker can open it later and tap **Phone … to confirm**.
- **The same code handles every call.** Saakshi checks for the private sentence first, then understands the work and reads it back.
- **Repeated messages are safe.** Each call is tied to Twilio's `CallSid`, and its steps are numbered. With a database, call progress is saved and encrypted, so any server can continue the call. Every `/twilio/*` request must have a valid Twilio signature.
- **Call logs show only who was called (worker or employer) and the result.** They never include names, numbers or words.

**Calls from any phone:** in Twilio, set your number's incoming voice webhook to `https://your-address/twilio/voice/incoming`, and its **call status changes** address to `https://your-address/twilio/voice/status`. Use HTTP POST for both. The second one tells Saakshi when the worker hangs up, so it can call the employer.

- **`INBOUND_MODE=answer`:** Saakshi answers straight away. The caller pays for the call.
- **`INBOUND_MODE=callback`:** Saakshi declines the call, waits about 3 seconds, then calls the saved number. That number must be one Saakshi may call.
- **Who is calling:** a worker is greeted by name. An employer is asked about each waiting entry. If a number has both accounts, it is treated as the worker's. In both modes, unknown callers hear in Hindi that the number is not registered. A call never creates an account.
- **Caller ID can be faked.** In `answer` mode, Saakshi trusts it. Before real use, add a spoken PIN or use `callback`, which only ever calls the saved number.

The demo number is in the US, and many Indian prepaid SIMs cannot call it. **In production, the worker would give a missed call to an Indian toll-free or missed-call number, such as one from Exotel or Knowlarity after KYC. In this demo, Saakshi calls the worker directly.**

**Check-in after two days:** if there have been no new or changed records for two days, Saakshi can make an ordinary call to ask whether there is anything to record. Use a scheduler to send `POST /tasks/silence-check` about every 15 minutes, with `Authorization: Bearer <TASKS_SECRET>`. **Saakshi does not set up this scheduler.** The worker is called at most once a day, within 30 minutes of their own safe time or 6 pm. It can call any worker who accepts calls, so getting one does not show who uses private support. Only the worker's own sentence, followed by "yes", can make a practice request. An unanswered call means nothing. To try it without waiting two days, the worker can go to **Me** and tap **Try that call now**.

**There is no box to enter any phone number.** The site is public, so that would let strangers call other people and use your Twilio credit. Saakshi can call only listed Indian mobile numbers, with a short limit on repeat calls.

</details>

## 🔐 Privacy design

**Accounts**
- Saakshi saves only salted `scrypt` hashes of PINs. Five wrong tries lock an account for 15 minutes.
- Sign-in uses `HttpOnly`, `SameSite=Strict` cookies. Saakshi saves only a hash of each sign-in key. Over `https`, the cookies are also marked `Secure`.
- Invites work once and last 7 days. Saakshi saves only a hash of each code. The code comes after `#` in the link, so opening the link does not put the code in web server logs.
- Each person can open only their own homes and records. Removing a link ends the employer's access straight away.
- Names and phone numbers are kept apart from the hash chain. Spoken words, replies and reasons are in the chain, and may include names. Deleting a worker's account deletes their whole record. Copies and backups made outside Saakshi are not deleted. If an employer deletes their account, their past replies stay in the worker's record.

**Private support**
- If a worker has set a sentence, Saakshi checks for it on every turn before understanding the work. It needs at least 85% text similarity. It does not use AI or emotion detection.
- If Saakshi finds the sentence, it removes it before using AI or saving the entry. It does not save the worker's exact words for the rest of that call. A close match keeps the words private too, but does not start the signal.
- Settings and requests are encrypted and kept in a separate file. The desk shows only a callback number, the times and a status. Data downloads leave all of this out.
- The closing line is different from the normal "saved" message. Saakshi does not say it if the request could not be saved.
- If Saakshi cannot open the support file, work calls still run. It does not save the worker's exact words or send them to AI, because it can no longer find and remove their sentence.

**Records and certificates**
- Saakshi does not save any call audio. It usually saves the words of work entries and replies.
- The app says "Tamper-proof" when the check passes. More exactly, the hash chain can detect edits, but cannot prevent them. Someone who controls the server could rebuild it or remove the newest records. To detect that, the latest hash must also be kept somewhere else.
- Certificates are signed with Ed25519, last 90 days, and can be cancelled at any time. They leave out pay, hours, private entries and spoken words. A printed or saved copy cannot be recalled, but checking it will show that it is no longer available.

### ⚠️ Known limitations

- **Phone numbers are not verified.** Someone could sign up with another person's number. There is no way to reset a forgotten PIN.
- **Saakshi cannot tell who is speaking.** Anyone using a signed-in device or answering a call could reply.
- **Phones need `https`.** Without it, the microphone is blocked and passwords are not protected on the network.
- **Speech services hear the whole call, including the private sentence.** Chrome, Sarvam AI or Twilio receives the speech before Saakshi can check it, and may keep its own logs. With Sarvam AI on a computer, both Chrome and Sarvam AI usually receive it. A real service needs speech recognition that it controls.
- **The signal can be missed.** The reserved question is the only sign that it worked, and there is no backup plan. Telling everyone about this feature could also make employers suspicious of the calls.
- **The server's data needs more protection.** Accounts and work records are not encrypted. Unless you set `SUPPORT_KEY`, the support key is in the same data folder as the support data. Support data is not deleted on a schedule.
- **It is built for a small pilot.** Saakshi does not make backups. Changes are saved one at a time, which will be slow with many users. Check your database's backup options.
- **Employers may refuse or retaliate.** Workers can keep every entry private, but the app cannot prevent this. Test it with a domestic workers' group before using it with real employers.
- **The Hindi and Tamil have not been checked by fluent speakers.**

## 🧪 What's real vs simulated

| Feature | Status |
| --- | --- |
| Accounts, invites, terms, records, pay, charts and certificates | Real, using only what people enter |
| The demo for judges | Made-up people and history, kept separate and clearly marked. They use the same code as everyone else and can never be phoned |
| Ringing, replies and updates between screens | Real and live. A screen must be open to ring. Otherwise, entries wait in the inbox |
| Voice in the app | Real, using Chrome or optional Sarvam AI. With Sarvam AI on a computer, Chrome shows live words and Sarvam AI gives the final ones. On phones, Sarvam AI's words appear after you stop speaking. Chrome's real recogniser was tested with computer-made English speech, not a microphone or real people. Hindi and Tamil were tested only with scripted words |
| Missed call in the app | The server really rings the same screen back, but it is not a phone network call |
| Calls to real phones | Built with Twilio and working on the live app, including keypad phones. All steps were also tested with a stand-in, including across two servers. Off unless set up |
| AI understanding and Sarvam AI | Built and off unless set up. Both were tested with stand-ins, never with live accounts |
| Private support | Practice only. No real help is sent |

**Saakshi is a prototype, not an emergency service. It does not replace 112, and it never contacts the police.**

## 🔭 Next steps

1. Test with 5–10 workers and 5 employers through a domestic workers' group. Measure how many entries get a reply.
2. Record at least 50 real spoken entries in different voices and noise levels, and report every error.
3. Verify phone numbers, and add a safe way to reset a PIN.
4. Let people sign up and agree terms by phone, so a keypad phone is enough.
5. Test live calls, and compare Indian phone providers.
6. Add a weekly summary call so employers can reply to several entries at once, then add Marathi.
7. Design private support with trained counsellors and worker groups, or remove it.

---

<div align="center">

**Saakshi · साक्षी** — *Her work, witnessed. Her voice, heard.*

[🌐 Live app](https://saakshi-app.vercel.app) · [▶️ Demo video](https://www.youtube.com/watch?v=IVybXdK6xyM)

</div>
