import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RESTAURANT_ORIGIN = '288 Musgrave Road, Coopers Plains, QLD 4108, Brisbane, Australia';

// In-memory webhook idempotency cache (bounded)
const processedWebhookEvents = new Set<string>();
function trackIdempotency(eventId: string): boolean {
  if (processedWebhookEvents.has(eventId)) return false;
  if (processedWebhookEvents.size > 5000) {
    const first = processedWebhookEvents.values().next().value;
    if (first) processedWebhookEvents.delete(first);
  }
  processedWebhookEvents.add(eventId);
  return true;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

interface DeliveryRulesInput {
  baseFee?: number;
  includedDistanceKm?: number;
  additionalRatePerKm?: number;
  maxRadiusKm?: number;
  minDeliveryOrder?: number;
  freeDeliveryAbove?: number | null;
  allowedPostcodes?: string[];
  peakHourSurcharge?: number;
  peakHourEnabled?: boolean;
}

function computeDeliveryPricing(params: {
  distanceKm: number;
  subtotal: number;
  postcode?: string;
  source?: string;
  rules: DeliveryRulesInput;
}) {
  const { distanceKm, subtotal, postcode, source, rules } = params;

  // Marketplace-managed deliveries (Uber Eats / DoorDash) must NOT incur direct restaurant delivery fees
  if (source === 'ubereats' || source === 'doordash') {
    return {
      eligible: true,
      fee: 0,
      distanceKm: 0,
      breakdown: 'Marketplace controls delivery pricing (direct restaurant fee $0.00).',
      freeDeliveryApplied: false,
      peakSurchargeApplied: 0,
    };
  }

  const baseFee = Number(rules.baseFee ?? 4.99);
  const includedKm = Number(rules.includedDistanceKm ?? 3);
  const additionalRate = Number(rules.additionalRatePerKm ?? 1.5);
  const maxRadiusKm = Number(rules.maxRadiusKm ?? 10);
  const minDeliveryOrder = Number(rules.minDeliveryOrder ?? 20);
  const freeAbove = rules.freeDeliveryAbove != null && Number(rules.freeDeliveryAbove) > 0
    ? Number(rules.freeDeliveryAbove)
    : null;
  const peakSurcharge = rules.peakHourEnabled ? Number(rules.peakHourSurcharge ?? 0) : 0;

  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    return { eligible: false, error: 'Invalid driving distance supplied.' };
  }

  if (distanceKm > maxRadiusKm) {
    return {
      eligible: false,
      distanceKm: roundMoney(distanceKm),
      error: `Address is ${roundMoney(distanceKm)} km away, which exceeds the maximum delivery driving distance of ${maxRadiusKm} km.`,
    };
  }

  if (Array.isArray(rules.allowedPostcodes) && rules.allowedPostcodes.length > 0 && postcode) {
    const cleanPc = postcode.trim();
    if (!rules.allowedPostcodes.includes(cleanPc)) {
      return {
        eligible: false,
        distanceKm: roundMoney(distanceKm),
        error: `Postcode ${cleanPc} is outside the configured delivery zones.`,
      };
    }
  }

  if (subtotal < minDeliveryOrder) {
    return {
      eligible: false,
      distanceKm: roundMoney(distanceKm),
      error: `Minimum delivery order is $${minDeliveryOrder.toFixed(2)} AUD (current subtotal $${subtotal.toFixed(2)}).`,
    };
  }

  if (freeAbove !== null && subtotal >= freeAbove) {
    return {
      eligible: true,
      fee: 0,
      distanceKm: roundMoney(distanceKm),
      freeDeliveryApplied: true,
      peakSurchargeApplied: 0,
      breakdown: `Free delivery applied (order >= $${freeAbove.toFixed(2)} AUD).`,
    };
  }

  const extraKm = Math.max(0, distanceKm - includedKm);
  const rawFee = baseFee + extraKm * additionalRate + peakSurcharge;
  const fee = roundMoney(rawFee);

  return {
    eligible: true,
    fee,
    distanceKm: roundMoney(distanceKm),
    freeDeliveryApplied: false,
    peakSurchargeApplied: roundMoney(peakSurcharge),
    breakdown: `Base $${baseFee.toFixed(2)} + ${extraKm.toFixed(2)} extra km × $${additionalRate.toFixed(2)}/km${peakSurcharge > 0 ? ` + $${peakSurcharge.toFixed(2)} peak` : ''}`,
  };
}

function verifyHmacSignature(payload: Buffer | string, secret: string, signatureHeader: string | undefined): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const provided = signatureHeader.replace(/^sha256=/i, '').trim();
  if (expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Capture raw body for webhook signature verification while parsing JSON
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Health & Server Timezone Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      app: 'EggTown POS',
      restaurant: 'The Egg Town Brisbane',
      timezone: 'Australia/Brisbane',
      serverTime: new Date().toISOString(),
    });
  });

  // Integration Configuration Status (NEVER exposes secret values!)
  app.get('/api/integrations/status', (_req, res) => {
    res.json({
      google_maps: {
        configured: Boolean(process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim()),
        requiredEnvVars: ['GOOGLE_MAPS_SERVER_API_KEY'],
      },
      stripe: {
        configured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
        webhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()),
        requiredEnvVars: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      },
      ubereats: {
        configured: Boolean(process.env.UBER_EATS_CLIENT_ID?.trim() && process.env.UBER_EATS_CLIENT_SECRET?.trim()),
        webhookConfigured: Boolean(process.env.UBER_EATS_WEBHOOK_SECRET?.trim()),
        requiredEnvVars: ['UBER_EATS_CLIENT_ID', 'UBER_EATS_CLIENT_SECRET', 'UBER_EATS_WEBHOOK_SECRET', 'UBER_EATS_STORE_ID'],
      },
      doordash: {
        configured: Boolean(process.env.DOORDASH_DEVELOPER_ID?.trim() && process.env.DOORDASH_SIGNING_SECRET?.trim()),
        webhookConfigured: Boolean(process.env.DOORDASH_WEBHOOK_SECRET?.trim()),
        requiredEnvVars: ['DOORDASH_DEVELOPER_ID', 'DOORDASH_KEY_ID', 'DOORDASH_SIGNING_SECRET', 'DOORDASH_WEBHOOK_SECRET'],
      },
      notifications: {
        smsConfigured: Boolean(process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim()),
        emailConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
        requiredEnvVars: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'RESEND_API_KEY'],
      },
      accounting: {
        configured: false,
        requiredEnvVars: ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET'],
      },
    });
  });

  // Test Connection Endpoint for Integrations Page
  app.post('/api/integrations/test', async (req, res) => {
    const provider = String(req.body?.provider ?? '');
    const allowed = ['google_maps', 'stripe', 'ubereats', 'doordash', 'notifications', 'accounting'];
    if (!allowed.includes(provider)) {
      res.status(400).json({ ok: false, message: 'Unsupported integration provider.' });
      return;
    }

    if (provider === 'google_maps') {
      const key = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim();
      if (!key) {
        res.json({ ok: false, connected: false, message: 'GOOGLE_MAPS_SERVER_API_KEY is not configured in server environment secrets.' });
        return;
      }
      res.json({ ok: true, connected: true, message: 'Google Maps Routes & Places server credential detected and ready.' });
      return;
    }

    if (provider === 'stripe') {
      const key = process.env.STRIPE_SECRET_KEY?.trim();
      if (!key) {
        res.json({ ok: false, connected: false, message: 'STRIPE_SECRET_KEY is not configured. Use Test Environment simulator or add Stripe secret key in server secrets.' });
        return;
      }
      res.json({ ok: true, connected: true, message: 'Stripe secret key detected on server. Ready for hosted Checkout Sessions.' });
      return;
    }

    if (provider === 'ubereats') {
      const configured = Boolean(process.env.UBER_EATS_CLIENT_ID?.trim() && process.env.UBER_EATS_CLIENT_SECRET?.trim());
      res.json({
        ok: configured,
        connected: configured,
        message: configured
          ? 'Uber Eats Merchant API credentials detected. Webhook endpoint /api/webhooks/ubereats active.'
          : 'Uber Eats credentials are not configured. Disabled by default; manual order entry and settlement CSV import remain available.',
      });
      return;
    }

    if (provider === 'doordash') {
      const configured = Boolean(process.env.DOORDASH_DEVELOPER_ID?.trim() && process.env.DOORDASH_SIGNING_SECRET?.trim());
      res.json({
        ok: configured,
        connected: configured,
        message: configured
          ? 'DoorDash Marketplace/Drive API credentials detected. Webhook endpoint /api/webhooks/doordash active.'
          : 'DoorDash credentials are not configured. Disabled by default; manual order entry and settlement CSV import remain available.',
      });
      return;
    }

    if (provider === 'notifications') {
      const sms = Boolean(process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim());
      const email = Boolean(process.env.RESEND_API_KEY?.trim());
      res.json({
        ok: sms || email,
        connected: sms || email,
        message: sms || email
          ? `Notification credentials detected (${[sms ? 'SMS' : '', email ? 'Email' : ''].filter(Boolean).join(', ')}).`
          : 'No SMS or Email provider keys configured. Browser audio alerts and printable receipts operate without external keys.',
      });
      return;
    }

    res.json({
      ok: false,
      connected: false,
      message: 'Accounting API integration not yet connected. Use CSV, Excel, and PDF financial exports in Reports.',
    });
  });

  // Authoritative Backend Delivery Fee Calculation
  app.post('/api/delivery/calculate', async (req, res) => {
    try {
      const {
        destinationAddress,
        postcode,
        subtotal,
        source,
        mode,
        manualDistanceKm,
        rules,
      } = req.body ?? {};

      const numericSubtotal = Number(subtotal ?? 0);
      const deliveryRules: DeliveryRulesInput = typeof rules === 'object' && rules ? rules : {};

      // Marketplace orders do not use direct delivery pricing
      if (source === 'ubereats' || source === 'doordash') {
        res.json({
          verified: true,
          ...computeDeliveryPricing({ distanceKm: 0, subtotal: numericSubtotal, source, rules: deliveryRules }),
        });
        return;
      }

      const mapsKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim();

      // Live Google Maps Routes API when configured and address provided
      if (mapsKey && typeof destinationAddress === 'string' && destinationAddress.trim().length > 4 && mode !== 'pos_manual' && mode !== 'test_simulator') {
        const routeRes = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': mapsKey,
            'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
          },
          body: JSON.stringify({
            origin: { address: RESTAURANT_ORIGIN },
            destination: { address: destinationAddress.trim() },
            travelMode: 'DRIVE',
            routingPreference: 'TRAFFIC_AWARE',
          }),
        });

        if (!routeRes.ok) {
          res.status(502).json({
            verified: false,
            eligible: false,
            error: 'Could not calculate driving route from Google Maps Routes API. Verify the destination address.',
          });
          return;
        }

        const routeJson = (await routeRes.json()) as {
          routes?: Array<{ distanceMeters?: number; duration?: string }>;
        };
        const meters = routeJson.routes?.[0]?.distanceMeters;
        if (typeof meters !== 'number') {
          res.status(400).json({
            verified: false,
            eligible: false,
            error: 'No drivable route found for that delivery address.',
          });
          return;
        }

        const drivingKm = meters / 1000;
        const pricing = computeDeliveryPricing({
          distanceKm: drivingKm,
          subtotal: numericSubtotal,
          postcode: typeof postcode === 'string' ? postcode : undefined,
          source,
          rules: deliveryRules,
        });

        res.json({
          verified: true,
          sourceEngine: 'google_maps_routes',
          origin: RESTAURANT_ORIGIN,
          duration: routeJson.routes?.[0]?.duration ?? null,
          ...pricing,
        });
        return;
      }

      // Authorized POS Manual Distance Entry or Clearly Labelled Test Simulator
      if (mode === 'pos_manual' || mode === 'test_simulator') {
        const dist = Number(manualDistanceKm);
        const pricing = computeDeliveryPricing({
          distanceKm: dist,
          subtotal: numericSubtotal,
          postcode: typeof postcode === 'string' ? postcode : undefined,
          source,
          rules: deliveryRules,
        });
        res.json({
          verified: mode === 'pos_manual',
          simulated: mode === 'test_simulator',
          sourceEngine: mode,
          origin: RESTAURANT_ORIGIN,
          ...pricing,
        });
        return;
      }

      // Production customer storefront when Google Maps is NOT configured:
      // Strictly refuse unverified automatic quotes per business rule Section 7
      res.json({
        verified: false,
        eligible: false,
        googleMapsConfigured: false,
        requiresManualQuote: true,
        error: 'Automatic live driving-distance delivery quotes require Google Maps Routes API credentials. Please choose Pickup, call 0478 635 605, or switch to the Test Environment simulator.',
      });
    } catch {
      res.status(500).json({ verified: false, eligible: false, error: 'Delivery calculation failed on server.' });
    }
  });

  // Google Places Autocomplete proxy (returns empty safely if not configured)
  app.post('/api/delivery/autocomplete', async (req, res) => {
    const queryText = String(req.body?.input ?? '').trim();
    const mapsKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim();
    if (!mapsKey || queryText.length < 3) {
      res.json({ configured: Boolean(mapsKey), suggestions: [] });
      return;
    }

    try {
      const response = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': mapsKey,
        },
        body: JSON.stringify({
          input: queryText,
          includedRegionCodes: ['au'],
          locationBias: {
            circle: {
              center: { latitude: -27.5612, longitude: 153.0352 }, // Coopers Plains QLD 4108
              radius: 20000.0,
            },
          },
        }),
      });
      if (!response.ok) {
        res.json({ configured: true, suggestions: [] });
        return;
      }
      const data = (await response.json()) as {
        suggestions?: Array<{ placePrediction?: { text?: { text?: string }; placeId?: string } }>;
      };
      const suggestions = (data.suggestions ?? [])
        .map((s) => ({
          description: s.placePrediction?.text?.text ?? '',
          placeId: s.placePrediction?.placeId ?? '',
        }))
        .filter((s) => s.description);
      res.json({ configured: true, suggestions });
    } catch {
      res.json({ configured: true, suggestions: [] });
    }
  });

  // Server-side Catalog, Coupon & Australian GST Order Total Verification
  async function runFirestorePublicQuery(collectionId: string): Promise<Array<{ id: string; fields: Record<string, Record<string, unknown>> }>> {
    const cfg = getFirebaseConfig();
    if (!cfg.projectId) return [];
    const databaseId = cfg.firestoreDatabaseId || '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId }],
            limit: 200,
          },
        }),
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return [];
      const rows = (await resp.json()) as Array<{ document?: { name?: string; fields?: Record<string, Record<string, unknown>> } }>;
      return rows
        .filter((r) => Boolean(r.document?.fields))
        .map((r) => ({
          id: String(r.document?.name ?? '').split('/').pop() || '',
          fields: r.document?.fields ?? {},
        }));
    } catch {
      return [];
    }
  }

  app.post('/api/pricing/verify', async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const requestedDiscount = Math.max(0, Number(req.body?.discountAmount ?? 0));
    const couponCode = typeof req.body?.couponCode === 'string' ? req.body.couponCode.trim().toUpperCase() : '';
    const deliveryFee = Math.max(0, Number(req.body?.deliveryFee ?? 0));
    const gstRegistered = Boolean(req.body?.gstRegistered);

    const [catalogDocs, modifierDocs, couponDocs] = await Promise.all([
      runFirestorePublicQuery('menu_products'),
      runFirestorePublicQuery('product_modifiers'),
      couponCode ? runFirestorePublicQuery('coupons') : Promise.resolve([]),
    ]);

    const productPriceMap = new Map<string, { price: number; gstClassification?: string }>();
    for (const d of catalogDocs) {
      const price = Number(decodeFirestoreValue(d.fields.price) ?? NaN);
      if (Number.isFinite(price) && price >= 0) {
        productPriceMap.set(d.id, {
          price,
          gstClassification: decodeFirestoreValue(d.fields.gstClassification) as string | undefined,
        });
      }
    }

    const modifierPriceMap = new Map<string, number>();
    for (const d of modifierDocs) {
      const price = Number(decodeFirestoreValue(d.fields.price) ?? NaN);
      if (Number.isFinite(price) && price >= 0) {
        modifierPriceMap.set(d.id, price);
      }
    }

    let subtotal = 0;
    let taxableTotal = 0;
    let catalogVerified = productPriceMap.size > 0;

    for (const item of items) {
      const qty = Math.max(1, Number(item.quantity ?? 1) || 1);
      const prodMatch = typeof item.productId === 'string' ? productPriceMap.get(item.productId) : undefined;
      let lineTotal = Math.max(0, Number(item.lineTotal ?? 0));
      let gstClass = item.gstClassification;

      if (prodMatch) {
        const addonList = Array.isArray(item.addons) ? item.addons : [];
        let addonsSum = 0;
        for (const a of addonList) {
          const modPrice = typeof a?.id === 'string' ? modifierPriceMap.get(a.id) : undefined;
          addonsSum += modPrice !== undefined ? modPrice : Math.max(0, Number(a?.price ?? 0));
        }
        lineTotal = roundMoney((prodMatch.price + addonsSum) * qty);
        gstClass = prodMatch.gstClassification || gstClass;
      } else if (productPriceMap.size > 0 && item.productId && !String(item.productId).startsWith('custom')) {
        catalogVerified = false;
      }

      subtotal += lineTotal;
      if (gstClass !== 'gst_free' && gstClass !== 'input_taxed') {
        taxableTotal += lineTotal;
      }
    }

    let discountAmount = requestedDiscount;
    if (couponCode && couponDocs.length > 0) {
      const matchedCoupon = couponDocs.find(
        (c) => String(decodeFirestoreValue(c.fields.code) ?? '').trim().toUpperCase() === couponCode
      );
      if (matchedCoupon) {
        const isActive = decodeFirestoreValue(matchedCoupon.fields.active) !== false;
        const minOrder = Math.max(0, Number(decodeFirestoreValue(matchedCoupon.fields.minOrder) ?? 0));
        const type = String(decodeFirestoreValue(matchedCoupon.fields.type) ?? 'fixed');
        const val = Math.max(0, Number(decodeFirestoreValue(matchedCoupon.fields.value) ?? 0));
        if (isActive && subtotal >= minOrder) {
          discountAmount =
            type === 'percent'
              ? roundMoney(subtotal * (Math.min(100, val) / 100))
              : roundMoney(Math.min(subtotal, val));
        }
      }
    }
    discountAmount = roundMoney(Math.min(subtotal, Math.max(0, discountAmount)));

    const discountedSubtotal = Math.max(0, subtotal - discountAmount);
    const taxableRatio = subtotal > 0 ? taxableTotal / subtotal : 1;
    const taxableAfterDiscount = discountedSubtotal * taxableRatio + deliveryFee;
    const total = roundMoney(discountedSubtotal + deliveryFee);
    // Australian GST-inclusive pricing: GST = inclusive taxable amount / 11 (never added again on top)
    const gstAmount = gstRegistered ? roundMoney(taxableAfterDiscount / 11) : 0;

    res.json({
      subtotal: roundMoney(subtotal),
      discountAmount,
      deliveryFee: roundMoney(deliveryFee),
      gstAmount,
      total,
      currency: 'AUD',
      catalogVerified,
    });
  });

  // Stripe Hosted Checkout Adapter (Never handles raw card numbers or CVV)
  app.post('/api/payments/stripe/create-checkout', async (req, res) => {
    const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      res.json({
        configured: false,
        message: 'Stripe is not configured on the server. Add STRIPE_SECRET_KEY in server secrets for live online card payments, or use Test Environment checkout simulation.',
      });
      return;
    }

    const { orderNumber, totalAud, customerEmail, returnUrl, environment } = req.body ?? {};
    const amountCents = Math.round(Number(totalAud ?? 0) * 100);
    if (!orderNumber || !Number.isFinite(amountCents) || amountCents < 50) {
      res.status(400).json({ configured: true, error: 'Invalid order amount for Stripe checkout.' });
      return;
    }

    try {
      const origin = typeof returnUrl === 'string' && returnUrl.startsWith('http')
        ? returnUrl
        : (process.env.APP_URL || 'http://localhost:3000');

      const form = new URLSearchParams();
      form.append('mode', 'payment');
      form.append('payment_method_types[0]', 'card');
      form.append('line_items[0][price_data][currency]', 'aud');
      form.append('line_items[0][price_data][product_data][name]', `The Egg Town Brisbane Order #${orderNumber}`);
      form.append('line_items[0][price_data][unit_amount]', String(amountCents));
      form.append('line_items[0][quantity]', '1');
      form.append('metadata[orderNumber]', String(orderNumber).slice(0, 64));
      form.append('metadata[environment]', environment === 'test' ? 'test' : 'production');
      if (typeof customerEmail === 'string' && customerEmail.includes('@')) {
        form.append('customer_email', customerEmail);
      }
      form.append('success_url', `${origin}?stripe_status=success&order=${encodeURIComponent(orderNumber)}&session_id={CHECKOUT_SESSION_ID}`);
      form.append('cancel_url', `${origin}?stripe_status=cancelled&order=${encodeURIComponent(orderNumber)}`);

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const data = (await stripeRes.json()) as { id?: string; url?: string; error?: { message?: string } };
      if (!stripeRes.ok || !data.url) {
        res.status(502).json({ configured: true, error: data.error?.message ?? 'Stripe Checkout session failed.' });
        return;
      }
      res.json({ configured: true, sessionId: data.id, checkoutUrl: data.url });
    } catch {
      res.status(500).json({ configured: true, error: 'Failed to communicate with Stripe.' });
    }
  });

  // Stripe Session Verification Endpoint
  app.post('/api/payments/stripe/verify-session', async (req, res) => {
    const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      res.json({ configured: false, verified: false, message: 'Stripe secret key is not configured on the server.' });
      return;
    }
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!/^cs_[A-Za-z0-9_]{8,128}$/.test(sessionId)) {
      res.status(400).json({ configured: true, verified: false, error: 'Invalid Stripe session identifier.' });
      return;
    }
    try {
      const stripeRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { Authorization: `Bearer ${secretKey}` },
      });
      const data = (await stripeRes.json()) as {
        id?: string;
        payment_status?: string;
        amount_total?: number;
        currency?: string;
        metadata?: { orderNumber?: string; environment?: string };
        error?: { message?: string };
      };
      if (!stripeRes.ok) {
        res.status(502).json({ configured: true, verified: false, error: data.error?.message ?? 'Stripe session lookup failed.' });
        return;
      }
      res.json({
        configured: true,
        verified: data.payment_status === 'paid',
        paymentStatus: data.payment_status ?? 'unpaid',
        amountTotalAud: roundMoney(Number(data.amount_total ?? 0) / 100),
        currency: (data.currency ?? 'aud').toUpperCase(),
        orderNumber: data.metadata?.orderNumber ?? null,
      });
    } catch {
      res.status(500).json({ configured: true, verified: false, error: 'Failed to verify Stripe payment session.' });
    }
  });

  // Stripe Webhook Endpoint (HMAC signature verification + idempotency)
  app.post('/api/webhooks/stripe', (req, res) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!secret) {
      res.status(503).json({ ok: false, message: 'Stripe webhook secret not configured.' });
      return;
    }
    const sigHeader = req.header('stripe-signature');
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('');
    // Parse t= and v1= from Stripe signature header
    const parts = Object.fromEntries((sigHeader ?? '').split(',').map((p) => p.split('=')));
    const signedPayload = `${parts.t ?? ''}.${rawBody.toString('utf8')}`;
    if (!parts.t || !parts.v1 || !verifyHmacSignature(signedPayload, secret, parts.v1)) {
      res.status(401).json({ ok: false, message: 'Invalid Stripe webhook signature.' });
      return;
    }
    const eventId = String(req.body?.id ?? '');
    if (eventId && !trackIdempotency(`stripe:${eventId}`)) {
      res.json({ ok: true, duplicate: true });
      return;
    }
    res.json({ ok: true, received: true, eventType: req.body?.type ?? 'unknown' });
  });

  // Uber Eats Approved Webhook Adapter (Disabled by default unless UBER_EATS_WEBHOOK_SECRET is set)
  app.post('/api/webhooks/ubereats', (req, res) => {
    const secret = process.env.UBER_EATS_WEBHOOK_SECRET?.trim();
    if (!secret) {
      res.status(503).json({ ok: false, message: 'Uber Eats integration is disabled (no webhook secret configured).' });
      return;
    }
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('');
    const sig = req.header('x-uber-signature');
    if (!verifyHmacSignature(rawBody, secret, sig)) {
      res.status(401).json({ ok: false, message: 'Invalid Uber Eats webhook signature.' });
      return;
    }
    const eventId = String(req.body?.event_id ?? '');
    if (eventId && !trackIdempotency(`ubereats:${eventId}`)) {
      res.json({ ok: true, duplicate: true });
      return;
    }
    res.json({ ok: true, accepted: true, eventId });
  });

  // DoorDash Approved Webhook Adapter (Disabled by default unless DOORDASH_WEBHOOK_SECRET is set)
  app.post('/api/webhooks/doordash', (req, res) => {
    const secret = process.env.DOORDASH_WEBHOOK_SECRET?.trim();
    if (!secret) {
      res.status(503).json({ ok: false, message: 'DoorDash integration is disabled (no webhook secret configured).' });
      return;
    }
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('');
    const sig = req.header('x-doordash-signature');
    if (!verifyHmacSignature(rawBody, secret, sig)) {
      res.status(401).json({ ok: false, message: 'Invalid DoorDash webhook signature.' });
      return;
    }
    const eventId = String(req.body?.event_id ?? req.body?.external_delivery_id ?? '');
    if (eventId && !trackIdempotency(`doordash:${eventId}`)) {
      res.json({ ok: true, duplicate: true });
      return;
    }
    res.json({ ok: true, accepted: true, eventId });
  });

  // =========================================================================
  // Backend Table QR Validation (Authoritative Firestore Verification)
  // =========================================================================
  let cachedFirebaseConfig: { projectId?: string; firestoreDatabaseId?: string } | null = null;
  function getFirebaseConfig() {
    if (cachedFirebaseConfig) return cachedFirebaseConfig;
    try {
      const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
      const raw = fs.readFileSync(cfgPath, 'utf-8');
      cachedFirebaseConfig = JSON.parse(raw) as { projectId?: string; firestoreDatabaseId?: string };
    } catch {
      cachedFirebaseConfig = {};
    }
    return cachedFirebaseConfig;
  }

  function decodeFirestoreValue(val: Record<string, unknown> | undefined): unknown {
    if (!val || typeof val !== 'object') return undefined;
    if ('stringValue' in val) return val.stringValue;
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('nullValue' in val) return null;
    if ('arrayValue' in val) {
      const arr = (val.arrayValue as { values?: Record<string, unknown>[] })?.values ?? [];
      return arr.map((v) => decodeFirestoreValue(v));
    }
    return undefined;
  }

  function parseFirestoreTableDoc(docObj: { name?: string; fields?: Record<string, Record<string, unknown>> }) {
    const id = String(docObj.name ?? '').split('/').pop() || '';
    const f = docObj.fields ?? {};
    return {
      id,
      tableNumber: String(decodeFirestoreValue(f.tableNumber) ?? ''),
      label: decodeFirestoreValue(f.label) as string | undefined,
      capacity: Number(decodeFirestoreValue(f.capacity) ?? 4),
      status: String(decodeFirestoreValue(f.status) ?? 'available'),
      zone: decodeFirestoreValue(f.zone) as string | undefined,
      activeSessionId: decodeFirestoreValue(f.activeSessionId) as string | undefined,
      qrToken: decodeFirestoreValue(f.qrToken) as string | undefined,
      qrVersion: Number(decodeFirestoreValue(f.qrVersion) ?? 1),
      qrEnabled: decodeFirestoreValue(f.qrEnabled) !== false,
    };
  }

  app.post('/api/tables/validate-qr', async (req, res) => {
    try {
      const rawTableId = typeof req.body?.tableId === 'string' ? req.body.tableId.trim() : '';
      const rawTableNumber = typeof req.body?.tableNumber === 'string' ? req.body.tableNumber.trim() : '';
      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';

      if (!rawTableId && !rawTableNumber) {
        res.status(400).json({ valid: false, error: 'Missing table identifier in QR code.' });
        return;
      }

      if (rawTableId && !/^[A-Za-z0-9_-]{1,64}$/.test(rawTableId)) {
        res.status(400).json({ valid: false, error: 'Invalid table ID format.' });
        return;
      }
      if (rawTableNumber && !/^[A-Za-z0-9 _-]{1,24}$/.test(rawTableNumber)) {
        res.status(400).json({ valid: false, error: 'Invalid table number format.' });
        return;
      }

      const cfg = getFirebaseConfig();
      const projectId = cfg.projectId;
      const databaseId = cfg.firestoreDatabaseId || '(default)';
      if (!projectId) {
        res.status(503).json({ valid: false, error: 'Table verification service unavailable.' });
        return;
      }

      const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/tables`;
      let matchedTable: ReturnType<typeof parseFirestoreTableDoc> | null = null;

      if (rawTableId) {
        const directRes = await fetch(`${baseUrl}/${encodeURIComponent(rawTableId)}`);
        if (directRes.ok) {
          const docJson = (await directRes.json()) as { name?: string; fields?: Record<string, Record<string, unknown>> };
          matchedTable = parseFirestoreTableDoc(docJson);
        }
      }

      if (!matchedTable && rawTableNumber) {
        const queryUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
        const queryRes = await fetch(queryUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'tables' }],
              limit: 100,
            },
          }),
        });
        if (queryRes.ok) {
          const queryJson = (await queryRes.json()) as Array<{
            document?: { name?: string; fields?: Record<string, Record<string, unknown>> };
          }>;
          const normalizedNeedle = rawTableNumber.replace(/^T/i, '').toLowerCase();
          for (const row of queryJson) {
            if (!row.document) continue;
            const parsed = parseFirestoreTableDoc(row.document);
            const normalizedNum = parsed.tableNumber.replace(/^T/i, '').toLowerCase();
            if (
              parsed.tableNumber.toLowerCase() === rawTableNumber.toLowerCase() ||
              normalizedNum === normalizedNeedle
            ) {
              matchedTable = parsed;
              break;
            }
          }
        }
      }

      if (!matchedTable) {
        res.status(404).json({
          valid: false,
          error: 'Table not recognised. Please scan a valid table QR code or ask restaurant staff.',
        });
        return;
      }

      if (matchedTable.status === 'disabled') {
        res.status(403).json({
          valid: false,
          error: `Table ${matchedTable.tableNumber} is currently disabled. Please ask staff for assistance.`,
        });
        return;
      }

      if (!matchedTable.qrEnabled) {
        res.status(403).json({
          valid: false,
          error: `QR ordering is disabled for Table ${matchedTable.tableNumber}. Please order with staff.`,
        });
        return;
      }

      // If table has a configured qrToken, require matching token (timing-safe comparison)
      if (matchedTable.qrToken) {
        const expectedBuf = Buffer.from(matchedTable.qrToken);
        const providedBuf = Buffer.from(rawToken);
        if (
          !rawToken ||
          expectedBuf.length !== providedBuf.length ||
          !crypto.timingSafeEqual(expectedBuf, providedBuf)
        ) {
          res.status(403).json({
            valid: false,
            error: `This QR code for Table ${matchedTable.tableNumber} has expired or been regenerated. Please scan the updated table QR.`,
          });
          return;
        }
      }

      res.json({
        valid: true,
        table: {
          id: matchedTable.id,
          tableNumber: matchedTable.tableNumber,
          label: matchedTable.label,
          capacity: matchedTable.capacity,
          status: matchedTable.status,
          zone: matchedTable.zone,
          activeSessionId: matchedTable.activeSessionId || null,
          qrVersion: matchedTable.qrVersion,
        },
      });
    } catch (error) {
      console.error('QR validation error:', error);
      res.status(500).json({ valid: false, error: 'Could not verify table QR code right now.' });
    }
  });

  // =========================================================================
  // Direct PDF Receipt / Invoice Email Delivery (Resend API when configured)
  // =========================================================================
  app.post('/api/receipts/email', async (req, res) => {
    try {
      const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
      const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim().slice(0, 200) : '';
      const textBody = typeof req.body?.textBody === 'string' ? req.body.textBody.trim().slice(0, 8000) : '';
      const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim().replace(/[^a-zA-Z0-9._-]/g, '_') : 'EggTown_Receipt.pdf';
      const pdfBase64 = typeof req.body?.pdfBase64 === 'string' ? req.body.pdfBase64.trim() : '';

      if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        res.status(400).json({ sent: false, configured: false, error: 'Please enter a valid recipient email address.' });
        return;
      }

      const resendKey = process.env.RESEND_API_KEY?.trim();
      if (!resendKey) {
        res.json({
          sent: false,
          configured: false,
          message: 'Direct email delivery is not configured on the server (RESEND_API_KEY missing).',
        });
        return;
      }

      const fromEmail =
        process.env.RESEND_FROM_EMAIL?.trim() || 'The Egg Town Brisbane <onboarding@resend.dev>';

      const payload: Record<string, unknown> = {
        from: fromEmail,
        to: [to],
        subject: subject || 'Your Receipt — The Egg Town Brisbane',
        text: textBody || 'Thank you for dining with The Egg Town Brisbane. Your receipt PDF is attached.',
      };

      if (pdfBase64 && pdfBase64.length <= 4_500_000) {
        payload.attachments = [
          {
            filename: filename.endsWith('.pdf') ? filename : `${filename}.pdf`,
            content: pdfBase64,
          },
        ];
      }

      const emailRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!emailRes.ok) {
        const errText = await emailRes.text().catch(() => '');
        res.status(502).json({
          sent: false,
          configured: true,
          error: `Email service rejected request (${emailRes.status}). ${errText.slice(0, 140)}`,
        });
        return;
      }

      const data = (await emailRes.json()) as { id?: string };
      res.json({
        sent: true,
        configured: true,
        emailId: data.id || null,
        message: `Receipt PDF emailed directly to ${to}.`,
      });
    } catch (error) {
      console.error('Receipt email error:', error);
      res.status(500).json({ sent: false, configured: true, error: 'Failed to send receipt email.' });
    }
  });

  // Mount Vite dev server or production static files
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // HMR is disabled in this environment; serve a zero-WebSocket /@vite/client shim
    // so CSS injection (updateStyle/removeStyle) and module HMR stubs work without WS errors.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EggTown POS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
