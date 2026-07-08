import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Fallback high-quality news content in case of API failure or missing keys
const DEFAULT_NEWS = [
  {
    title: "Monsoon-Proofing Exterior Walls and Wet Area Crack Sealing across Kerala",
    summary: "With Kerala's extreme monsoon seasons, structural experts recommend a triple-layered water protection system. Applying high-performance elastomeric waterproofing membranes on exterior concrete surfaces before painting prevents micro-cracks from allowing damp seepage into master bedrooms.",
    sourceName: "Kerala Property & Construction Review",
    sourceUrl: "https://www.thehindu.com/real-estate/kerala-monsoon-proofing-housing-materials/article67000000.ece",
    category: "Monsoon Tips",
    publishedDate: "July 2026"
  },
  {
    title: "Advanced Polyurethane & Anti-Algal Weatherproof Exterior Coatings Launch in Kochi",
    summary: "Leading premium paint brands have introduced next-generation PU-reinforced paints to combat tropical humidity and algae discoloration in South India. These new formulations offer 10-year resistance against fungus growth on high-end coastal villas.",
    sourceName: "Kochi Coating Technologies Journal",
    sourceUrl: "https://www.deccanherald.com/business/eco-friendly-housing-kerala-paints-growth-234567.html",
    category: "Painting News",
    publishedDate: "June 2026"
  },
  {
    title: "Eco-Friendly Wood Coatings and Teak Trim Preservatives Dominate Kerala Luxury Renovation",
    summary: "Luxury homes in Ernakulam and Kozhikode are transitioning away from high-gloss chemical varnishes. The latest design trend prioritizes low-VOC natural oils and water-based matte polyurethane coatings that celebrate and protect precious teakwood grains safely.",
    sourceName: "South Indian Architectural Digest",
    sourceUrl: "https://www.architecturaldigest.in/content/kerala-contemporary-home-design-trends/",
    category: "Home Improvement",
    publishedDate: "June 2026"
  },
  {
    title: "Preventing Interior Damp Patches and Mould During Kerala's Rainy Seasons",
    summary: "A practical guide for coastal residences highlights the importance of breathable primers and structural ventilation. Before applying interior emulsions, technicians must ensure walls have a moisture level below 12% using digital moisture meters.",
    sourceName: "Kerala Home Maintenance Guide",
    sourceUrl: "https://www.manoramaonline.com/homestyle/spotlight/contemporary-home-with-traditional-touch-kerala.html",
    category: "Monsoon Tips",
    publishedDate: "July 2026"
  },
  {
    title: "Bespoke Venetian Plaster and Italian Texture Finishes Dominate Ernakulam Living Rooms",
    summary: "Bespoke texture overlays are replacing standard flat paints in Kerala's elite addresses. High-end homeowners are hiring certified master artisans to apply authentic burnished lime plaster finishes to living room accent walls for a luxurious marble-like luster.",
    sourceName: "Luxe Living Kerala",
    sourceUrl: "https://www.architecturaldigest.in/content/kerala-contemporary-home-design-trends/",
    category: "Painting News",
    publishedDate: "July 2026"
  },
  {
    title: "Integrating Dynamic Nalukettu Inner Courtyards with Contemporary Minimalist Palettes",
    summary: "The hottest architecture trend in Kerala fuses central open courtyards with modern industrial finishes. Homeowners are pairing traditional carved pillars with light sand, warm terracotta, and textured beige paint tones to achieve a clean heritage aesthetic.",
    sourceName: "Modern Heritage Kerala Weekly",
    sourceUrl: "https://www.manoramaonline.com/homestyle/spotlight/contemporary-home-with-traditional-touch-kerala.html",
    category: "Home Improvement",
    publishedDate: "May 2026"
  }
];

// Memory cache for News to prevent hitting rate limits and speed up standard page views
let cachedNews: any = null;
let lastFetchTime: number = 0;
const CACHE_DURATION = 3 * 60 * 60 * 1000; // 3 hours cache duration

// Lazy initialization of GoogleGenAI client to avoid crash on startup if GEMINI_API_KEY is missing
let aiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  if (!aiClient) {
    const key = process.env.GEMINI_API_KEY;
    if (key) {
      aiClient = new GoogleGenAI({
        apiKey: key,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          }
        }
      });
    }
  }
  return aiClient;
}

// Shared flag to track if Gemini API quota has been exhausted
let isGeminiQuotaExceeded = false;
let geminiQuotaResetTime = 0;

function handleGeminiQuotaError(err: any, contextMessage: string) {
  const errMsg = err?.message || String(err);
  const isQuota = errMsg.includes("429") || 
                  errMsg.toLowerCase().includes("quota") || 
                  errMsg.includes("RESOURCE_EXHAUSTED") ||
                  err?.status === 429 ||
                  err?.code === 429;
                  
  if (isQuota) {
    isGeminiQuotaExceeded = true;
    geminiQuotaResetTime = Date.now() + 30 * 60 * 1000; // Block requests for 30 minutes
    console.warn(`[Graceful Fallback] ${contextMessage} - Quota Limit Exceeded. Activating offline fallback for the next 30 minutes.`);
  } else {
    console.warn(`[Graceful Fallback] ${contextMessage} - Service Unavailable: ${errMsg.slice(0, 150)}`);
  }
}

function checkGeminiQuota(): boolean {
  if (isGeminiQuotaExceeded) {
    if (Date.now() > geminiQuotaResetTime) {
      isGeminiQuotaExceeded = false; // Reset period ended
      return true;
    }
    return false; // Quota still considered exceeded, use fallback immediately
  }
  return true;
}

// Service Worker Route
app.get("/sw.js", (req, res) => {
  res.setHeader("Content-Type", "application/javascript");
  res.send(`
    const CACHE_NAME = 'professional-painters-v1';
    const ASSETS_TO_CACHE = [
      '/',
      '/index.html',
      '/src/main.tsx',
      '/src/index.css',
      '/src/assets/images/brand_logo_1783286847671.jpg'
    ];

    self.addEventListener('install', (event) => {
      event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
          console.log('[Service Worker] Pre-caching offline assets');
          return cache.addAll(ASSETS_TO_CACHE).catch(err => {
            console.warn('[Service Worker] Pre-caching failed:', err);
          });
        }).then(() => self.skipWaiting())
      );
    });

    self.addEventListener('activate', (event) => {
      event.waitUntil(
        caches.keys().then((cacheNames) => {
          return Promise.all(
            cacheNames.map((cache) => {
              if (cache !== CACHE_NAME) {
                console.log('[Service Worker] Clearing old cache:', cache);
                return caches.delete(cache);
              }
            })
          );
        }).then(() => self.clients.claim())
      );
    });

    self.addEventListener('fetch', (event) => {
      if (event.request.method !== 'GET') return;

      const url = new URL(event.request.url);

      // Ignore Firebase, Firestore, and other external APIs
      if (
        url.hostname.includes('firestore.googleapis.com') ||
        url.hostname.includes('identitytoolkit.googleapis.com') ||
        url.hostname.includes('securetoken.googleapis.com') ||
        url.pathname.startsWith('/api/')
      ) {
        return;
      }

      // Handle navigation requests - Network First with local Cache Fallback
      if (event.request.mode === 'navigate') {
        event.respondWith(
          fetch(event.request)
            .then((response) => {
              const responseClone = response.clone();
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(event.request, responseClone);
              });
              return response;
            })
            .catch(() => {
              return caches.match('/').then((cached) => {
                return cached || caches.match('/index.html');
              });
            })
        );
        return;
      }

      const isImage = 
        url.pathname.match(/\\.(png|jpg|jpeg|gif|svg|webp|ico)$/i) || 
        url.hostname.includes('unsplash.com') ||
        url.hostname.includes('mixkit.co');

      if (isImage) {
        // Cache-First with network fallback for images
        event.respondWith(
          caches.match(event.request).then((cachedResponse) => {
            if (cachedResponse) {
              return cachedResponse;
            }

            return fetch(event.request)
              .then((response) => {
                if (!response || (response.status !== 200 && response.status !== 0)) {
                  return response;
                }

                const responseClone = response.clone();
                caches.open(CACHE_NAME).then((cache) => {
                  cache.put(event.request, responseClone);
                });
                return response;
              })
              .catch(() => null);
          })
        );
      } else {
        // Stale-While-Revalidate for JS/CSS and local assets
        event.respondWith(
          caches.match(event.request).then((cachedResponse) => {
            const fetchPromise = fetch(event.request)
              .then((networkResponse) => {
                if (networkResponse && networkResponse.status === 200) {
                  const responseClone = networkResponse.clone();
                  caches.open(CACHE_NAME).then((cache) => {
                    cache.put(event.request, responseClone);
                  });
                }
                return networkResponse;
              })
              .catch(() => null);

            return cachedResponse || fetchPromise;
          })
        );
      }
    });
  `);
});

// API Routes
app.get("/api/news", async (req, res) => {
  try {
    const forceSync = req.query.force === "true";
    const now = Date.now();

    // Serve from cache if available, fresh, and sync is not forced
    if (cachedNews && !forceSync && (now - lastFetchTime < CACHE_DURATION)) {
      console.log("Serving Kerala industry insights from server cache...");
      return res.json({
        success: true,
        grounded: true,
        news: cachedNews,
        message: "Loaded from server-side industry cache."
      });
    }

    const ai = getAiClient();
    if (!ai || !checkGeminiQuota()) {
      const reason = !ai ? "GEMINI_API_KEY is not configured" : "Gemini API quota is currently restricted";
      console.log(`Serving high-quality offline Kerala trends: ${reason}.`);
      return res.json({
        success: true,
        grounded: false,
        news: DEFAULT_NEWS,
        message: "Offline pre-curated industry updates loaded."
      });
    }

    console.log("Fetching live Kerala home improvement news with Google Search grounding...");
    const prompt = `Find and summarize exactly 6 of the absolute latest home improvement developments, interior design trends, structural weatherproofing innovations, painting industry updates, or monsoon wall maintenance and mold prevention tips specifically in Kerala, India (Year: 2026). 
    Ensure you return items covering three specific categories: "Home Improvement" (e.g. villa design, courtyard renos), "Painting News" (e.g. textured finishes, coating updates), and "Monsoon Tips" (e.g. leak protection, water-proofing, moisture prevention).
    Provide exact article references, publication names, or source links from real online sources. Make sure the content is highly localized for Kerala cities like Kochi, Trivandrum, Kozhikode, and Thrissur.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { 
                type: Type.STRING,
                description: "Catchy, professional, and exciting title of the Kerala home improvement trend, painting news, or monsoon tip"
              },
              summary: { 
                type: Type.STRING, 
                description: "2 to 3 sentences detailed summary explaining the trend or news with practical advice for Kerala homeowners"
              },
              sourceName: { 
                type: Type.STRING,
                description: "Name of the real newspaper, news site, design blog, or regional publication (e.g. Manorama Online, The Hindu, Mathrubhumi, AD India)"
              },
              sourceUrl: { 
                type: Type.STRING,
                description: "A real web link to the source if found on Google Search, otherwise general news URL"
              },
              category: { 
                type: Type.STRING,
                description: "Must be exactly one of: Home Improvement, Painting News, Monsoon Tips"
              },
              publishedDate: { 
                type: Type.STRING,
                description: "Estimated or real publication period (e.g. June 2026)"
              }
            },
            required: ["title", "summary", "sourceName", "sourceUrl", "category", "publishedDate"],
          }
        }
      }
    });

    const text = response.text;
    if (!text) {
      throw new Error("Empty response received from Gemini API");
    }

    const newsData = JSON.parse(text);
    
    // Save to memory cache
    cachedNews = newsData;
    lastFetchTime = now;

    return res.json({
      success: true,
      grounded: true,
      news: newsData,
      message: "Live grounded Kerala industry updates loaded."
    });

  } catch (error: any) {
    handleGeminiQuotaError(error, "Grounded news fetch");
    
    // Save offline fallback into memory cache for 30 minutes on error to prevent rate limit spamming
    cachedNews = DEFAULT_NEWS;
    lastFetchTime = Date.now() - CACHE_DURATION + (30 * 60 * 1000); // 30 mins retry window

    return res.json({
      success: true,
      grounded: false,
      news: DEFAULT_NEWS,
      message: "Resilient fallback loaded due to service error."
    });
  }
});

app.post("/api/recommend-colors", async (req, res) => {
  try {
    const { selectedHex, colorName, activeComponent, roomType } = req.body;
    
    if (!selectedHex) {
      return res.status(400).json({ success: false, error: "selectedHex is required." });
    }

    const hex = selectedHex.startsWith("#") ? selectedHex : `#${selectedHex}`;
    const comp = activeComponent || "wall";
    const space = roomType || "living";

    // Standard high-quality local design database for premium fallback
    const getFallbackRecommendation = (inputHex: string, componentType: string, room: string) => {
      // Determine if dark or light input
      let r = 240, g = 240, b = 240;
      const cleanHex = inputHex.replace("#", "");
      if (cleanHex.length === 6) {
        r = parseInt(cleanHex.substring(0, 2), 16);
        g = parseInt(cleanHex.substring(2, 4), 16);
        b = parseInt(cleanHex.substring(4, 6), 16);
      }
      const brightness = (r * 299 + g * 587 + b * 114) / 1000;
      const isDark = brightness < 130;

      // Create beautiful Kerala palettes procedurally
      const defaultName = colorName || (isDark ? "Malabar Night" : "Varkala Shell");

      if (isDark) {
        // Dark input - usually used as an accent or bold wall
        return {
          paletteName: "Kerala Heritage Velvet",
          theme: "Traditional Dramatic Mood",
          description: `An elegant luxury coupling that highlights your bold choice of ${defaultName} with high-reflectance Malabar neutrals and warm timber undertones.`,
          wall: {
            name: "Alappuzha Shell",
            hex: "#f5efe6",
            desc: "A warm, comforting sandy cream that softens the room and maximizes space."
          },
          accent: {
            name: defaultName,
            hex: inputHex,
            desc: "Your chosen primary color, serving as a powerful and mysterious focal point."
          },
          trim: {
            name: "Nilgiri Frost",
            hex: "#eaeae3",
            desc: "A clean, structural stone-gray trim that borders the design cleanly."
          },
          keralaInspiration: "Inspired by the play of warm tropical afternoon sun through teakwood lattices on traditional Nalukettu inner courtyards."
        };
      } else {
        // Light input - usually used as wall or trim
        return {
          paletteName: "Backwater Serenity",
          theme: "Coastal Minimalist Luxury",
          description: `A peaceful, airy combination that pairs your light choice of ${defaultName} with a striking, deep oceanic accent and high-reflection trims.`,
          wall: {
            name: defaultName,
            hex: inputHex,
            desc: "Your chosen primary color, acting as a clean, spacious backdrop for the room."
          },
          accent: {
            name: "Backwater Teal",
            hex: "#165b65",
            desc: "A majestic aquatic green-blue that grounds the room with biophilic luxury."
          },
          trim: {
            name: "Malabar Mist",
            hex: "#f4f6f6",
            desc: "A crisp morning-dew white that reflects natural light beautifully across moldings."
          },
          keralaInspiration: "Inspired by the mist rising over Kumarakom lagoons at dawn, framed by deep coconut groves and white-sand coastal banks."
        };
      }
    };

    const ai = getAiClient();
    if (!ai || !checkGeminiQuota()) {
      const reason = !ai ? "GEMINI_API_KEY is not configured" : "Gemini API quota is currently restricted";
      console.log(`Serving premium procedural color recommendation: ${reason}.`);
      const recommendation = getFallbackRecommendation(hex, comp, space);
      return res.json({
        success: true,
        offline: true,
        recommendation,
        message: "Offline color recommendation generated."
      });
    }

    console.log(`Generating AI color recommendations based on primary color: ${hex} (${colorName || "Custom"}), target: ${comp}, space: ${space}`);
    
    const prompt = `You are a world-class luxury interior designer and architectural coating expert specializing in high-end homes in Kerala, India.
    
    The user has selected a primary paint color with hex code "${hex}" (known as "${colorName || "Custom Paint Formulation"}") to paint the "${comp}" component of their "${space}" project.
    
    Your goal is to generate a highly professional, cohesive 3-color palette (consisting of 'wall', 'accent', and 'trim' colors) designed specifically around this choice.
    
    CRITICAL DESIGN RULES:
    1. One of the three colors in your returned palette MUST have the EXACT hex code "${hex}". Assign this exact hex code to whichever component the user selected it for: "${comp}". Use "${colorName || "Custom Paint Formulation"}" as its name, or improve it to a poetic Kerala-themed name.
    2. The other two colors MUST complement "${hex}" flawlessly based on classic color theory and modern architectural standards.
       - The 'wall' color should be a sophisticated mid-tone or soft neutral that covers large surfaces elegantly.
       - The 'accent' color should be a rich, high-contrast hue that adds depth and focuses attention on highlight features.
       - The 'trim' color should be a clean, crisp, high-reflectance neutral (like soft whites, sands, or light grays) to border walls, doors, and cornices cleanly.
    3. Every color name MUST evoke the breathtaking natural landscapes, culture, or heritage of Kerala, India (e.g., 'Ashtamudi Deep Blue', 'Malabar Teak', 'Spice Route Gold', 'Kovalam Sunrise', 'Nilgiri Mist', 'Periyar Leaf').
    4. Provide a creative name for the overall palette, the core theme (e.g. "Modern Tropical", "Heritage Estate", "Contemporary Coastal"), and a poetic 1-2 sentence architectural justification of the color pairing.
    5. Provide a specific, highly vivid "keralaInspiration" detailing the regional landmark, material, climate, or heritage that inspired this palette.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            paletteName: {
              type: Type.STRING,
              description: "A highly creative, elegant name for the 3-color palette"
            },
            theme: {
              type: Type.STRING,
              description: "The core design style, e.g., 'Heritage Fusion', 'Biophilic Tropical', 'Coastal Minimalism'"
            },
            description: {
              type: Type.STRING,
              description: "A professional and poetic 1-2 sentence description explaining why these three colors pair perfectly."
            },
            wall: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: "Kerala-themed name of the wall color" },
                hex: { type: Type.STRING, description: "6-character hex code starting with #" },
                desc: { type: Type.STRING, description: "Brief description of the color's role on the main walls" }
              },
              required: ["name", "hex", "desc"]
            },
            accent: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: "Kerala-themed name of the accent color" },
                hex: { type: Type.STRING, description: "6-character hex code starting with #" },
                desc: { type: Type.STRING, description: "Brief description of the color's role as a dramatic focal point" }
              },
              required: ["name", "hex", "desc"]
            },
            trim: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING, description: "Kerala-themed name of the trim and molding color" },
                hex: { type: Type.STRING, description: "6-character hex code starting with #" },
                desc: { type: Type.STRING, description: "Brief description of the color's role framing the space" }
              },
              required: ["name", "hex", "desc"]
            },
            keralaInspiration: {
              type: Type.STRING,
              description: "A gorgeous, descriptive sentence relating the palette to Kerala's rich culture, architecture, or geography."
            }
          },
          required: ["paletteName", "theme", "description", "wall", "accent", "trim", "keralaInspiration"]
        }
      }
    });

    const text = response.text;
    if (!text) {
      throw new Error("Empty response received from Gemini API");
    }

    const recommendation = JSON.parse(text);
    return res.json({
      success: true,
      offline: false,
      recommendation,
      message: "AI color recommendation generated successfully."
    });

  } catch (error: any) {
    handleGeminiQuotaError(error, "Color recommendations");
    // Safe graceful fallback in case of rate limits or other API errors
    try {
      const { selectedHex, colorName, activeComponent, roomType } = req.body;
      const hex = selectedHex || "#eae6df";
      const comp = activeComponent || "wall";
      const space = roomType || "living";
      
      let r = 234, g = 230, b = 223;
      const cleanHex = hex.replace("#", "");
      if (cleanHex.length === 6) {
        r = parseInt(cleanHex.substring(0, 2), 16);
        g = parseInt(cleanHex.substring(2, 4), 16);
        b = parseInt(cleanHex.substring(4, 6), 16);
      }
      const brightness = (r * 299 + g * 587 + b * 114) / 1000;
      const isDark = brightness < 130;

      const fallbackPal = isDark ? {
        paletteName: "Kerala Heritage Velvet",
        theme: "Traditional Dramatic Mood",
        description: `An elegant luxury coupling that highlights your bold choice of ${colorName || "Custom shade"} with high-reflectance Malabar neutrals and warm timber undertones.`,
        wall: {
          name: "Alappuzha Shell",
          hex: "#f5efe6",
          desc: "A warm, comforting sandy cream that softens the room and maximizes space."
        },
        accent: {
          name: colorName || "Custom shade",
          hex: hex,
          desc: "Your chosen primary color, serving as a powerful and mysterious focal point."
        },
        trim: {
          name: "Nilgiri Frost",
          hex: "#eaeae3",
          desc: "A clean, structural stone-gray trim that borders the design cleanly."
        },
        keralaInspiration: "Inspired by the play of warm tropical afternoon sun through teakwood lattices on traditional Nalukettu inner courtyards."
      } : {
        paletteName: "Backwater Serenity",
        theme: "Coastal Minimalist Luxury",
        description: `A peaceful, airy combination that pairs your light choice of ${colorName || "Custom shade"} with a striking, deep oceanic accent and high-reflection trims.`,
        wall: {
          name: colorName || "Custom shade",
          hex: hex,
          desc: "Your chosen primary color, acting as a clean, spacious backdrop for the room."
        },
        accent: {
          name: "Backwater Teal",
          hex: "#165b65",
          desc: "A majestic aquatic green-blue that grounds the room with biophilic luxury."
        },
        trim: {
          name: "Malabar Mist",
          hex: "#f4f6f6",
          desc: "A crisp morning-dew white that reflects natural light beautifully across moldings."
        },
        keralaInspiration: "Inspired by the mist rising over Kumarakom lagoons at dawn, framed by deep coconut groves and white-sand coastal banks."
      };

      return res.json({
        success: true,
        offline: true,
        recommendation: fallbackPal,
        message: "Fallback color recommendation loaded due to API interruption."
      });
    } catch (fallbackErr) {
      return res.status(500).json({
        success: false,
        error: "Technical error in color recommendation system."
      });
    }
  }
});

app.post("/api/chat", async (req, res) => {
  const { message, history } = req.body;
  const offlineAnswers: { [key: string]: string } = {
    monsoon: "For Kerala's intense monsoon, we recommend applying a triple-coat of elastomeric waterproofing membrane (damp block) to a DFT of 150 microns. Ensure the substrate's moisture level is under 12% before painting to avoid bubbling.",
    dampness: "Interior dampness is usually caused by lateral water entry or capillary rising damp. We recommend structural pressure grouting with polyurethane grout, followed by a breathable glass-fiber mesh and anti-efflorescence primer.",
    emulsion: "Luxury silk emulsions (like Asian Paints Royale or Jotun Fenomastic) provide a spectacular velvet finish. However, for maximum lifespan in Kerala's high humidity, ensure 2 coats of alkali-resistant acrylic primer are applied.",
    budget: "A standard 2BHK interior repaint in Kerala with luxury silk emulsions starts around ₹35,000 including surface preparation. Exterior painting for villas starts at ₹45,000 depending on waterproofing requirements.",
    general: "As a 'Professional Painters' coating engineer, I recommend always testing the wall moisture content with a digital spectrometer before applying paint. Let us book a free site visit to do this for you!"
  };

  try {
    if (!message) {
      return res.status(400).json({ success: false, error: "Message is required." });
    }

    const ai = getAiClient();

    if (!ai || !checkGeminiQuota()) {
      const reason = !ai ? "GEMINI_API_KEY is not configured" : "Gemini API quota is currently restricted";
      console.log(`Serving helpful offline expert response: ${reason}.`);
      const msgLower = message.toLowerCase();
      let reply = offlineAnswers.general;
      if (msgLower.includes("monsoon") || msgLower.includes("rain") || msgLower.includes("weather")) {
        reply = offlineAnswers.monsoon;
      } else if (msgLower.includes("damp") || msgLower.includes("moisture") || msgLower.includes("leak") || msgLower.includes("seep")) {
        reply = offlineAnswers.dampness;
      } else if (msgLower.includes("emulsion") || msgLower.includes("paint") || msgLower.includes("brand") || msgLower.includes("texture")) {
        reply = offlineAnswers.emulsion;
      } else if (msgLower.includes("cost") || msgLower.includes("price") || msgLower.includes("budget") || msgLower.includes("estimate")) {
        reply = offlineAnswers.budget;
      }

      return res.json({
        success: true,
        reply,
        offline: true
      });
    }

    // Prepare contents array for Gemini API
    const contents: any[] = [];
    if (history && Array.isArray(history)) {
      for (const turn of history) {
        if (turn.role && turn.text) {
          contents.push({
            role: turn.role === "assistant" || turn.role === "model" ? "model" : "user",
            parts: [{ text: turn.text }]
          });
        }
      }
    }
    contents.push({
      role: "user",
      parts: [{ text: message }]
    });

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: contents,
      config: {
        systemInstruction: "You are a professional Senior Coating Engineer and Master Painter representing 'Professional Painters' in Kerala, India. Provide extremely helpful, technically accurate, and highly specific painting advice, waterproofing advice, color consulting suggestions, and regional Kerala considerations (such as heavy monsoon preparation, high humidity, saline sea-breeze resistance for coastal areas, wood coating care for teakwood, and anti-fungal treatments). Answer directly, in a helpful and friendly tone, and keep the responses concise and under 3 sentences so that they fit nicely in a compact floating chat box. Always offer to have our team perform a free high-tech digital moisture check and diagnostic site visit."
      }
    });

    const replyText = response.text || "I apologize, but I could not process that request. Let us organize a free professional site diagnostic to analyze your walls!";
    return res.json({
      success: true,
      reply: replyText,
      offline: false
    });

  } catch (error: any) {
    handleGeminiQuotaError(error, "Expert chat system");
    
    // Attempt offline fallback dynamically in catch block to ensure high-uptime resilience
    try {
      const msgLower = (message || "").toLowerCase();
      let reply = offlineAnswers.general;
      if (msgLower.includes("monsoon") || msgLower.includes("rain") || msgLower.includes("weather")) {
        reply = offlineAnswers.monsoon;
      } else if (msgLower.includes("damp") || msgLower.includes("moisture") || msgLower.includes("leak") || msgLower.includes("seep")) {
        reply = offlineAnswers.dampness;
      } else if (msgLower.includes("emulsion") || msgLower.includes("paint") || msgLower.includes("brand") || msgLower.includes("texture")) {
        reply = offlineAnswers.emulsion;
      } else if (msgLower.includes("cost") || msgLower.includes("price") || msgLower.includes("budget") || msgLower.includes("estimate")) {
        reply = offlineAnswers.budget;
      }

      return res.json({
        success: true,
        reply,
        offline: true,
        message: "Loaded dynamic fallback due to high-demand rate limiting."
      });
    } catch {
      return res.status(500).json({
        success: false,
        error: "Technical error in expert chat system."
      });
    }
  }
});

// Vite Middleware & SPA serving
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
