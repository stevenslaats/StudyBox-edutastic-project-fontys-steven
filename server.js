const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
require('dotenv').config();

const { GoogleGenerativeAI } = require('@google/generative-ai');
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Maak de server aan
const app = express();
app.use(cors());
app.use(express.json());

// 1. Stel de database verbinding in
const db = mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
});

// Functie die de AI aanroept en controleert (max 3 pogingen)
async function genereerQuizJSON(thema, pogingen = 3) {
    for (let i = 0; i < pogingen; i++) {
        try {
            // We dwingen 'application/json' af
            const model = genAI.getGenerativeModel({
                model: "gemini-2.5-flash",
                generationConfig: { responseMimeType: "application/json" }
            });

            const prompt = `Genereer in totaal 10 originele en educatieve quizvragen over het exacte sub-thema '${thema}' voor een kind van 10 jaar oud.
Belangrijk: Zorg dat de vragen specifiek en gevarieerd zijn om herhaling te voorkomen.
Genereer EXACT 8 meerkeuzevragen en 2 open vragen.
Gebruik exact deze structuur (geef een array van objecten terug):
[
  { 
    "type": "meerkeuze",
    "vraag": "...", 
    "opties": ["...", "...", "..."], 
    "correcte_optie": "...",
    "hint": "Geef een korte, aanmoedigende hint voor als het kind het antwoord niet weet."
  },
  { 
    "type": "open",
    "vraag": "...", 
    "opties": [], 
    "correcte_optie": "...",
    "hint": "Geef een korte, aanmoedigende hint voor als het kind het antwoord niet weet."
  }
]`;

            const result = await model.generateContent(prompt);
            const text = result.response.text();
            console.log("Raw Gemini Response:", text); // <-- Debugging line

            // Valideren: zet direct om naar een echt Javascript object
            const parsedJSON = JSON.parse(text);
            return parsedJSON;

        } catch (error) {
            console.warn(`Poging ${i + 1} mislukt om JSON te verwerken. Fout: ${error.message}`);
            if (i === pogingen - 1) {
                throw new Error("De AI kon geen geldige vragenlijst genereren na meerdere pogingen.");
            }
        }
    }
}

// Functie die de AI aanroept om theorie te genereren
async function genereerTheorie(thema) {
    try {
        const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
        const prompt = `Schrijf een boeiende en educatieve theorie over het historische thema '${thema}'. 
Het moet specifiek geschreven zijn voor een kind van 10 jaar oud. Gebruik maximaal 3 alinea's. 
Maak het spannend, begrijpelijk en leerzaam. Geef de tekst als gewone tekst terug (geen markdown).`;

        const result = await model.generateContent(prompt);
        return result.response.text();
    } catch (error) {
        console.error("Fout bij theorie generatie:", error);
        throw new Error("Kon geen theorie genereren.");
    }
}

// Route voor het ophalen van theorie
app.get('/api/theorie/:thema', async (req, res) => {
    const thema = req.params.thema;

    try {
        console.log(`Bezig met genereren van theorie over: ${thema}...`);
        const theorie = await genereerTheorie(thema);

        res.json({ succes: true, thema: thema, theorie: theorie });
    } catch (error) {
        console.error("Fout bij API:", error);
        res.status(500).json({ succes: false, foutmelding: error.message });
    }
});

// De officiële route voor je app
app.get('/api/quiz/:thema', async (req, res) => {
    const thema = req.params.thema;

    try {
        console.log(`Bezig met genereren van vragen over: ${thema}...`);

        const vragen = await genereerQuizJSON(thema);

        res.json({
            succes: true,
            thema: thema,
            aantal: vragen.length,
            vragen: vragen
        });

    } catch (error) {
        console.error("Fout bij API:", error);
        res.status(500).json({ succes: false, foutmelding: error.message });
    }
});

// Route: Score opslaan en Badges controleren
app.post('/api/score', (req, res) => {
    const user_id = 2;
    const period_id = 1;
    const { score, totaal_vragen } = req.body;

    const insertQuizQuery = "INSERT INTO QUIZ_RESULT (user_id, period_id, score, totaal_vragen) VALUES (?, ?, ?, ?)";
    db.query(insertQuizQuery, [user_id, period_id, score, totaal_vragen], (err, result) => {
        if (err) return res.status(500).json({ succes: false, foutmelding: "Fout bij opslaan quiz resultaat." });

        const checkBadgeQuery = "SELECT id FROM BADGE WHERE vereiste_score <= ?";
        db.query(checkBadgeQuery, [score], (err, badges) => {
            if (err) return res.status(500).json({ succes: false, foutmelding: "Score opgeslagen, maar fout bij badge controle." });

            if (badges.length > 0) {
                const verdiende_badge_id = badges[0].id;

                const insertBadgeQuery = "INSERT IGNORE INTO USER_BADGE (user_id, badge_id) VALUES (?, ?)";
                db.query(insertBadgeQuery, [user_id, verdiende_badge_id], (err) => {
                    if (err) console.error("Fout bij uitdelen badge:", err);

                    res.json({ succes: true, bericht: "Score opgeslagen!", badge_verdiend: true });
                });
            } else {
                res.json({ succes: true, bericht: "Score opgeslagen!", badge_verdiend: false });
            }
        });
    });
});

// Route: Gegevens ophalen voor het Ouder Dashboard
app.get('/api/dashboard/:userId', (req, res) => {
    const parentId = req.params.userId;

    const dashboardQuery = `
        SELECT 
            U.gebruikersnaam AS kind_naam, 
            Q.score, 
            Q.totaal_vragen, 
            Q.datum AS quiz_datum,
            B.naam AS badge_naam
        FROM USER U
        JOIN QUIZ_RESULT Q ON U.id = Q.user_id
        LEFT JOIN USER_BADGE UB ON U.id = UB.user_id
        LEFT JOIN BADGE B ON UB.badge_id = B.id
        WHERE U.parent_id = ?
        ORDER BY Q.datum DESC
    `;

    db.query(dashboardQuery, [parentId], (err, result) => {
        if (err) {
            console.error("Fout bij ophalen dashboard data:", err);
            return res.status(500).json({ succes: false, foutmelding: "Kon dashboard niet laden." });
        }
        res.json({ succes: true, data: result });
    });
});

// 3. Start de server op poort 5001
const PORT = 5001;
app.listen(PORT, () => {
    console.log(`Server draait op http://localhost:${PORT}`);
});