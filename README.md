# Haazri

Haazri is a voice work record for household workers in India.
After work, Sunita gives a missed call, Haazri calls back, and she says what she did. Her employer confirms or disputes it by voice.
Each month, both can hear the same summary, and Sunita can share a certificate that anyone can check.

<!-- Screenshot placeholder: save an image as docs/screenshot.png, then replace this line with ![Haazri](docs/screenshot.png) -->
*Screenshot goes here.*

## Run it

You need Docker with Compose 2.24 or newer. You do not need any keys or a `.env` file.

```
docker compose up
```

Open **http://localhost:3000**.

After changing the code, use `docker compose up --build`. To delete all saved data, use `docker compose down -v`.

Without Docker (Node.js 20 or newer): `npm ci`, then `npm start`. Run the tests with `npm test`.

## Use the voice flow

**Use Chrome, allow the microphone, and stay online.** Chrome's speech recognition uses an online service. The microphone works only on `localhost` or an `https` address, so opening `http://192.168.x.x:3000` on a phone gives you typing only.

1. Choose Hindi, Tamil or English. The speaker button reads each choice aloud.
2. Tap **Missed call**, wait two seconds, then tap **Answer**.
3. After the greeting, say: *"Joshi ji ke ghar khana banaya, dedh ghanta."* Leave something out, and Haazri asks only for that.
4. Haazri reads the entry back. Say *haan* to save it or *badalna hai* to change it.
5. Open **Employer** and tap **Listen and answer**. Choose whether to record the reply, then say *haan*. The entry becomes **Confirmed by both**. If you say *nahi*, Haazri asks what is wrong and keeps both accounts.
6. Open **My work** and choose **October 2026**. The amount due is **₹6,500**. Tap **Read aloud** to hear the summary.
7. Tap **Share my work record**, check what will be shared, and say *haan* or tap **Yes, share**. Open the certificate and follow its QR code to the check page.

**Typing is the backup.** A text box appears if voice is not available or after two failed tries. You can also open it at any time with **Type instead**.

If your device has no Hindi or Tamil voice, Haazri says so and shows its words on screen. You can install a voice in your device's language settings, or use Sarvam AI.

### Try the safety signal

The signal is optional and private. During a work call, say the sentence for any language:

| Language | Sentence |
| --- | --- |
| Hindi | kal steel ke dibbe saaf karungi |
| Tamil | naalaikku steel dabba kazhuvuven |
| English | I will clean the steel boxes tomorrow |

Haazri asks, "Same time tomorrow as well?" If the answer is yes, it saves a request for the simulated counsellor and says the agreed closing line. If the answer is no or unclear, it saves nothing. The work call then carries on.

To see requests, open **Demo controls**, then **Counsellor screen**. Demo controls also has 12 test cases, and each one includes a privacy check.

## Settings

Every setting is optional. Copy `.env.example` to `.env` to change them.

| Variable | What it does |
| --- | --- |
| `DEMO_MODE` | `true` by default. `false` removes the demo controls and the counsellor screen, including their routes. |
| `PORT` | The port when running without Docker. The default is 3000. |
| `DATA_DIR` | The data folder when running without Docker. The default is `data/`. |
| `PUBLIC_BASE_URL` | Your public `https` address. Twilio needs it, and so do QR codes that another phone will open. |
| `LLM_API_KEY` | Turns on AI understanding through an OpenAI-compatible API. |
| `LLM_BASE_URL` | The AI address. The default is `https://api.openai.com/v1`. |
| `LLM_MODEL` | The AI model. The default is `gpt-4o-mini`. |
| `SARVAM_API_KEY` | Turns on Sarvam AI speech: `saaras:v4` for listening and `bulbul:v4-flash` for speaking. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Turn on **Call my real phone**. All three and `PUBLIC_BASE_URL` are needed. |
| `TWILIO_ALLOWED_NUMBERS` | The only numbers Haazri may call, separated by commas. **Set this if others can open the app.** If it is empty, they can make it call any Indian mobile number at your cost. |

Labels at the top of the app show which services are on. If AI understanding fails or takes more than 6 seconds, Haazri uses its built-in rules. If Sarvam AI fails, Haazri uses browser speech.

## How it works

```
 Browser (voice or typing)        Twilio call (optional)
            |                               |
            +---------------+---------------+
                            v
                server/conversation.js
                            |
              1. safety.js checks the words first
                 |                        |
        "yes" to the reserved       work words only
              question                    |
                 |             2. rules in parser.js,
                 |                or AI if a key is set
                 |                        |
                 |             3. read back; save only
                 |                after a "yes"
                 v                        v
       safety-requests.json        work-ledger.json
                 |                (linked by SHA-256)
                 |                        |
                 v               views.js, pay.js and
        counsellor screen          certificates.js
           (demo only)                    |
                                          v
                             employer, history, certificate
```

| File | Job |
| --- | --- |
| `server/index.js` | Web server and routes |
| `server/conversation.js` | One work call, step by step. Browser, Twilio and demo calls all use it |
| `server/parser.js`, `numbers.js`, `text.js`, `dates.js` | Understand Hindi, Tamil, English and mixed speech without AI |
| `server/safety.js` | Finds the safety sentence with fixed text matching |
| `server/store.js` | Saves data and checks the hash chain |
| `server/views.js` | Decides what the worker and employer can each see |
| `server/pay.js` | Works out monthly pay with plain arithmetic, never AI |
| `server/certificates.js` | Creates and checks certificates |
| `server/providers.js` | Connects to the optional AI, Sarvam AI and Twilio services |
| `server/i18n.js` | Almost every line Haazri speaks. The safety lines are in `safety.js` |
| `server/demo.js`, `seed.js` | Demo cases and sample data |
| `public/` | The app, written in plain HTML, CSS and JavaScript |

### Rules for the record

- **Nothing is guessed.** Haazri asks for any missing detail and saves an entry only after a clear yes.
- **Silence never confirms.** "Yes, but…" does not count as a yes either.
- **Pay counts only entries confirmed by both.** Two work entries on the same day count as one day.
- **Corrections need a new reply.** The earlier version and reply stay in the record.
- **Earlier months are closed.** Workers can add or correct entries only in the current month. Employers can still reply to older entries. All dates use Indian time.
- **The amount due appears after the month ends.** Until then, the remaining days would wrongly count as absences.

## Privacy and trust

**The safety signal is kept separate**

- The safety check runs first on every turn of a call. It uses text matching with a similarity of at least 0.85, not AI or emotion detection.
- If it finds the sentence, it removes it before the parser, the ledger or the AI service sees her words. The ledger does not keep her exact words from that call.
- A close miss never starts a signal. From that point in the call, her words do not go to the AI service. The ledger does not keep her exact words from that call either.
- A request contains only an ID, when it was made, the callback time and a status. It is kept in its own file. Employer, history, certificate and sharing code never reads that file.
- If a request cannot be saved, Haazri does not say the closing line.
- Call replies have the same format whether or not the signal was used. The words leave the screen when the call ends, the server does not log them, and the app does not store API replies for offline use.

**The employer's view is limited.** Employers see the entry and their own reply, never Sunita's exact words or audio. A reply is recorded only with their consent, and the recording stays in that browser page until it is closed or reloaded.

**Changes to the record can be detected**

- Each change is a new event linked to the one before it with SHA-256. `GET /api/ledger/verify` reports the first event that fails.
- A certificate check rebuilds the certificate from the ledger. It fails if either one was edited. Certificates leave out pay, advances and spoken words.
- The hash chain shows edits, but it cannot prevent them. Someone who controls the server could rebuild the whole chain, or remove the newest events. To detect that, the latest hash must also be kept somewhere outside the server.

**Limits of this prototype**

- **There is no login.** Anyone who can open the app can see every screen, including the counsellor screen. Use only made-up data, and do not put it on a public server with real people's information.
- **Outside speech services hear the whole call.** Chrome, Sarvam AI or Twilio turns speech into text before Haazri can check it, so it also receives the safety sentence. Their own logs may keep it. A real service needs speech recognition that it controls.
- **The sentences are the same for everyone, and are listed in this README.** In a real service, each worker would choose her own in private.
- **A normal "saved" message sounds like the closing line.** After an unclear safety answer, Sunita could hear it later and think a request was made. Test this wording with workers and counsellors before real use.

## Simulated or real

| Feature | In this prototype |
| --- | --- |
| Voice input and speech | Real, using the browser or optional Sarvam AI |
| Understanding, read-back and replies | Real |
| Ledger, pay, certificates and QR checks | Real |
| Missed call and callback | Simulated. With Twilio, a button starts a real call, but missed calls are not detected |
| Employer call | Simulated on the Employer screen |
| Counsellor | Simulated. No alert is sent and nobody is contacted |
| People and October 2026 records | Made-up sample data |

**This is a demo, not an emergency service. It does not replace 112.** Haazri never contacts the police.

The automated tests use stand-ins for the AI service and Twilio. Sarvam AI has no automated tests. None of the three has been tested with a live account, so try each one with your own keys before showing it.

## Next steps for the finale

1. Set up a real missed-call number and call employers by phone.
2. Add secure sign-in for workers, employers and counsellors.
3. Design the safety signal with domestic worker groups and trained counsellors, including private sentences and clear response times.
4. Test with workers, different accents and noisy places, and have fluent speakers check every Hindi and Tamil line.
5. Use speech recognition that Haazri controls for safety-sensitive calls.
6. Record several homes in one call, and add Marathi for Pune.
7. Keep the latest ledger hash outside the server, for example by sending it to both people each month.
