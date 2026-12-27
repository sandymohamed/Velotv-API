const { Router } = require("express");
const { createHash, randomUUID } = require("node:crypto");
const { z } = require("zod");
const { authenticate } = require("../middleware/auth");
const { transaction } = require("../config/database");
const { HttpError } = require("../utils/errors");

const eventTypes = [
  "app_opened",
  "home_loaded",
  "playlist_loaded",
  "live_category_opened",
  "live_playback_started",
  "movies_category_opened",
  "movie_playback_started",
  "series_category_opened",
  "episode_playback_started",
  "playback_completed",
  "playback_error",
  "playlist_sync_completed",
];
const eventSchema = z
  .object({
    android_id: z.string().regex(/^[a-f0-9]{16}$/i),
    type: z.number().int().positive().max(2147483647).default(1),
    app_version: z.string().trim().max(40).default(""),
    platform: z.enum(["android", "android_tv"]).default("android"),
    event_id: z.string().uuid().optional(),
    event_type: z.enum(eventTypes),
    occurred_at: z.string().datetime({ offset: true }).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
const campaignSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(1000).default(""),
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }),
    max_devices: z.number().int().min(20).max(100000),
    auto_enrollment: z.boolean().default(true),
    auto_activation: z.boolean().default(true),
    detailed_tracking: z.boolean().default(true),
    default_demo_playlist_id: z.number().int().positive().nullable().optional(),
    status: z.enum(["draft", "active", "paused", "completed"]).default("draft"),
  })
  .strict()
  .refine((v) => new Date(v.ends_at) > new Date(v.starts_at), {
    message: "End date must be after start date.",
  });
const campaignPatchSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(1000).optional(),
    starts_at: z.string().datetime({ offset: true }).optional(),
    ends_at: z.string().datetime({ offset: true }).optional(),
    max_devices: z.number().int().min(20).max(100000).optional(),
    auto_enrollment: z.boolean().optional(),
    auto_activation: z.boolean().optional(),
    detailed_tracking: z.boolean().optional(),
    default_demo_playlist_id: z.number().int().positive().nullable().optional(),
    status: z.enum(["draft", "active", "paused", "completed"]).optional(),
  })
  .strict();
const playlistSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).default(""),
    playlist_json: z.record(z.string(), z.unknown()),
    change_note: z.string().trim().max(500).default(""),
  })
  .strict();

const digest = (id) =>
  createHash("sha256")
    .update("velotv-testing-v1:" + id.toLowerCase())
    .digest("hex");
const iso = (value) =>
  new Date(value).toISOString().slice(0, 19).replace("T", " ");

async function completeExpiredCampaigns(pool) {
  await pool.execute(
    "UPDATE velotv_testing_campaigns SET status='completed',updated_at=UTC_TIMESTAMP() WHERE status='active' AND NOT EXISTS (SELECT 1 FROM velotv_testing_campaign_windows w WHERE w.campaign_id=velotv_testing_campaigns.id AND w.ends_at>UTC_TIMESTAMP())",
  );
}

function testingRoutes(pool, key) {
  const router = Router();
  router.use("/api/admin/console/testing", authenticate(pool, key, ["admin"]));

  router.get("/api/admin/console/testing/overview", async (_req, res) => {
    const [[totals]] = await pool.execute(`SELECT
      (SELECT COUNT(*) FROM velotv_testing_campaigns) campaigns,
      (SELECT COUNT(*) FROM velotv_testing_devices WHERE status='active') active_devices,
      (SELECT COUNT(*) FROM velotv_testing_devices WHERE status='pending') pending_devices,
      (SELECT COUNT(*) FROM velotv_testing_daily_activity WHERE activity_date=UTC_DATE() AND app_opened=1) active_today,
      (SELECT COUNT(*) FROM velotv_testing_feedback WHERE status IN ('new','investigating')) open_feedback`);
    res.json({ totals });
  });

  router.get("/api/admin/console/testing/campaigns", async (_req, res) => {
    await completeExpiredCampaigns(pool);
    const [campaigns] = await pool.execute(`SELECT c.*,
      (SELECT COUNT(*) FROM velotv_testing_devices d WHERE d.campaign_id=c.id) enrolled_devices,
      (SELECT COUNT(*) FROM velotv_testing_devices d WHERE d.campaign_id=c.id AND d.status='active') active_devices,
      (SELECT COUNT(*) FROM velotv_testing_devices d WHERE d.campaign_id=c.id AND d.status='pending') pending_devices
      FROM velotv_testing_campaigns c ORDER BY c.id DESC`);
    res.json({ campaigns });
  });

  router.post("/api/admin/console/testing/campaigns", async (req, res) => {
    const v = campaignSchema.parse(req.body);
    const id = await transaction(pool, async (db) => {
      const [r] = await db.execute(
        `INSERT INTO velotv_testing_campaigns
        (name,description,starts_at,ends_at,max_devices,auto_enrollment,auto_activation,detailed_tracking,default_demo_playlist_id,status,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [
          v.name,
          v.description,
          iso(v.starts_at),
          iso(v.ends_at),
          v.max_devices,
          v.auto_enrollment,
          v.auto_activation,
          v.detailed_tracking,
          v.default_demo_playlist_id ?? null,
          v.status,
          req.user.id,
        ],
      );
      await db.execute(
        "INSERT INTO velotv_testing_campaign_windows(campaign_id,starts_at,ends_at,reason,created_by) VALUES (?,?,?,?,?)",
        [
          r.insertId,
          iso(v.starts_at),
          iso(v.ends_at),
          "Initial campaign period",
          req.user.id,
        ],
      );
      await db.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_campaign_created", r.insertId],
      );
      return r.insertId;
    });
    res.status(201).json({ id });
  });

  router.patch("/api/admin/console/testing/campaigns/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const v = campaignPatchSchema.parse(req.body);
    await transaction(pool, async (db) => {
      const [[old]] = await db.execute(
        "SELECT * FROM velotv_testing_campaigns WHERE id=? FOR UPDATE",
        [id],
      );
      if (!old) throw new HttpError(404, "Campaign not found.");
      const starts = v.starts_at ? iso(v.starts_at) : old.starts_at,
        ends = v.ends_at ? iso(v.ends_at) : old.ends_at;
      if (new Date(ends) <= new Date(starts))
        throw new HttpError(400, "End date must be after start date.");
      const max = v.max_devices ?? old.max_devices;
      const [[{ enrolled }]] = await db.execute(
        "SELECT COUNT(*) enrolled FROM velotv_testing_devices WHERE campaign_id=? AND status IN ('pending','active')",
        [id],
      );
      if (max < enrolled)
        throw new HttpError(
          409,
          "Capacity cannot be lower than currently enrolled devices.",
        );
      await db.execute(
        `UPDATE velotv_testing_campaigns SET name=?,description=?,starts_at=?,ends_at=?,max_devices=?,
        auto_enrollment=?,auto_activation=?,detailed_tracking=?,default_demo_playlist_id=?,status=?,updated_at=UTC_TIMESTAMP() WHERE id=?`,
        [
          v.name ?? old.name,
          v.description ?? old.description,
          starts,
          ends,
          max,
          v.auto_enrollment ?? Boolean(old.auto_enrollment),
          v.auto_activation ?? Boolean(old.auto_activation),
          v.detailed_tracking ?? Boolean(old.detailed_tracking),
          v.default_demo_playlist_id === undefined
            ? old.default_demo_playlist_id
            : v.default_demo_playlist_id,
          v.status ?? old.status,
          id,
        ],
      );
      if (v.starts_at || v.ends_at)
        await db.execute(
          "INSERT INTO velotv_testing_campaign_windows(campaign_id,starts_at,ends_at,reason,created_by) VALUES (?,?,?,?,?)",
          [id, starts, ends, "Campaign period updated", req.user.id],
        );
      await db.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_campaign_updated", id],
      );
    });
    res.json({ id });
  });

  router.post(
    "/api/admin/console/testing/campaigns/:id/windows",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const v = z
        .object({
          starts_at: z.string().datetime({ offset: true }),
          ends_at: z.string().datetime({ offset: true }),
          reason: z.string().trim().max(500).default(""),
        })
        .strict()
        .refine((x) => new Date(x.ends_at) > new Date(x.starts_at))
        .parse(req.body);
      const [r] = await pool.execute(
        "SELECT id FROM velotv_testing_campaigns WHERE id=?",
        [id],
      );
      if (!r.length) throw new HttpError(404, "Campaign not found.");
      const [insert] = await pool.execute(
        "INSERT INTO velotv_testing_campaign_windows(campaign_id,starts_at,ends_at,reason,created_by) VALUES (?,?,?,?,?)",
        [id, iso(v.starts_at), iso(v.ends_at), v.reason, req.user.id],
      );
      await pool.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_campaign_window_added", insert.insertId],
      );
      res.status(201).json({ id: insert.insertId });
    },
  );

  router.get(
    "/api/admin/console/testing/campaigns/:id/windows",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const [windows] = await pool.execute(
        "SELECT * FROM velotv_testing_campaign_windows WHERE campaign_id=? ORDER BY starts_at,id",
        [id],
      );
      res.json({ windows });
    },
  );

  router.get(
    "/api/admin/console/testing/campaigns/:id/report",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const [daily] = await pool.execute(
        "SELECT activity_date,COUNT(*) devices, SUM(app_opened) app_opened, SUM(playlist_loaded) playlist_loaded, SUM(live_opened) live_opened, SUM(movies_opened) movies_opened, SUM(series_opened) series_opened, SUM(playlist_sync_completed) playlist_sync_completed, SUM(playback_started) playback_started, SUM(playback_completed) playback_completed, SUM(playback_errors) playback_errors FROM velotv_testing_daily_activity WHERE campaign_id=? GROUP BY activity_date ORDER BY activity_date DESC LIMIT 90",
        [id],
      );
      const [events] = await pool.execute(
        "SELECT e.event_type,COUNT(*) total FROM velotv_testing_events e JOIN velotv_testing_devices d ON d.id=e.testing_device_id WHERE d.campaign_id=? GROUP BY e.event_type ORDER BY total DESC",
        [id],
      );
      res.json({ daily, events });
    },
  );

  router.get(
    "/api/admin/console/testing/campaigns/:id/devices",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const status = z
        .enum(["all", "pending", "active", "rejected", "completed"])
        .default("all")
        .parse(req.query.status);
      const [devices] = await pool.execute(
        `SELECT id,campaign_id,CONCAT(CONVERT(LEFT(device_digest,8) USING utf8mb4),'…') device_ref,device_type,app_version,platform,status,enrolled_at,approved_at,last_seen_at,last_playlist_version,last_playback_at,last_error_at,notes
      FROM velotv_testing_devices WHERE campaign_id=? AND (?='all' OR status=?) ORDER BY last_seen_at DESC,enrolled_at DESC`,
        [id, status, status],
      );
      res.json({ devices });
    },
  );

  router.post(
    "/api/admin/console/testing/devices/:id/decision",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const v = z
        .object({
          action: z.enum(["approve", "reject"]),
          notes: z.string().trim().max(1000).default(""),
        })
        .strict()
        .parse(req.body);
      await transaction(pool, async (db) => {
        const [[device]] = await db.execute(
          "SELECT * FROM velotv_testing_devices WHERE id=? FOR UPDATE",
          [id],
        );
        if (!device) throw new HttpError(404, "Testing device not found.");
        if (v.action === "approve") {
          const [[campaign]] = await db.execute(
            "SELECT * FROM velotv_testing_campaigns WHERE id=? FOR UPDATE",
            [device.campaign_id],
          );
          const [[{ active }]] = await db.execute(
            "SELECT COUNT(*) active FROM velotv_testing_devices WHERE campaign_id=? AND status IN ('pending','active')",
            [device.campaign_id],
          );
          // This is an explicit administrator approval; it may exceed the campaign cap.
          await db.execute(
            "UPDATE velotv_testing_devices SET status='active',approved_at=UTC_TIMESTAMP(),notes=? WHERE id=?",
            [v.notes, id],
          );
        } else
          await db.execute(
            "UPDATE velotv_testing_devices SET status='rejected',notes=? WHERE id=?",
            [v.notes, id],
          );
        await db.execute(
          "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
          [req.user.id, "testing_device_" + v.action, id],
        );
      });
      res.json({ id, status: v.action === "approve" ? "active" : "rejected" });
    },
  );

  router.get(
    "/api/admin/console/testing/devices/:id/activity",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const [daily] = await pool.execute(
        "SELECT * FROM velotv_testing_daily_activity WHERE testing_device_id=? ORDER BY activity_date DESC LIMIT 90",
        [id],
      );
      const [events] = await pool.execute(
        "SELECT event_type,event_data,occurred_at,received_at FROM velotv_testing_events WHERE testing_device_id=? ORDER BY occurred_at DESC LIMIT 200",
        [id],
      );
      res.json({ daily, events });
    },
  );

  router.get("/api/admin/console/testing/playlists/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const [[playlist]] = await pool.execute(
      "SELECT id,name,description,version,status,playlist_json FROM velotv_testing_demo_playlists WHERE id=?",
      [id],
    );
    if (!playlist) throw new HttpError(404, "Demo playlist not found.");
    const [versions] = await pool.execute(
      "SELECT version,change_note,created_at FROM velotv_testing_playlist_versions WHERE playlist_id=? ORDER BY version DESC",
      [id],
    );
    res.json({ playlist, versions });
  });
  router.get("/api/admin/console/testing/playlists", async (_req, res) => {
    const [playlists] = await pool.execute(
      "SELECT id,name,description,version,status,created_at,updated_at FROM velotv_testing_demo_playlists ORDER BY id DESC",
    );
    res.json({ playlists });
  });
  router.post("/api/admin/console/testing/playlists", async (req, res) => {
    const v = playlistSchema.parse(req.body);
    const id = await transaction(pool, async (db) => {
      const [r] = await db.execute(
        "INSERT INTO velotv_testing_demo_playlists(name,description,playlist_json,created_by,updated_by) VALUES (?,?,CAST(? AS JSON),?,?)",
        [
          v.name,
          v.description,
          JSON.stringify(v.playlist_json),
          req.user.id,
          req.user.id,
        ],
      );
      await db.execute(
        "INSERT INTO velotv_testing_playlist_versions(playlist_id,version,playlist_json,change_note,created_by) VALUES (?,1,CAST(? AS JSON),?,?)",
        [
          r.insertId,
          JSON.stringify(v.playlist_json),
          v.change_note,
          req.user.id,
        ],
      );
      await db.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_demo_playlist_created", r.insertId],
      );
      return r.insertId;
    });
    res.status(201).json({ id, version: 1 });
  });
  router.patch("/api/admin/console/testing/playlists/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id),
      v = playlistSchema.parse(req.body);
    const version = await transaction(pool, async (db) => {
      const [[old]] = await db.execute(
        "SELECT * FROM velotv_testing_demo_playlists WHERE id=? FOR UPDATE",
        [id],
      );
      if (!old) throw new HttpError(404, "Demo playlist not found.");
      if (old.status === "archived")
        throw new HttpError(409, "Archived playlist cannot be edited.");
      const next = old.version + 1;
      await db.execute(
        "UPDATE velotv_testing_demo_playlists SET name=?,description=?,playlist_json=CAST(? AS JSON),version=?,updated_by=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
        [
          v.name,
          v.description,
          JSON.stringify(v.playlist_json),
          next,
          req.user.id,
          id,
        ],
      );
      await db.execute(
        "INSERT INTO velotv_testing_playlist_versions(playlist_id,version,playlist_json,change_note,created_by) VALUES (?,?,CAST(? AS JSON),?,?)",
        [id, next, JSON.stringify(v.playlist_json), v.change_note, req.user.id],
      );
      await db.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_demo_playlist_updated", id],
      );
      return next;
    });
    res.json({ id, version });
  });
  router.post(
    "/api/admin/console/testing/devices/:id/resync",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const [r] = await pool.execute(
        "UPDATE velotv_testing_devices SET last_playlist_version=NULL WHERE id=?",
        [id],
      );
      if (!r.affectedRows)
        throw new HttpError(404, "Testing device not found.");
      await pool.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_device_resync_requested", id],
      );
      res.json({
        id,
        resync_requested: true,
        delivery:
          "The device receives the current published version on its next testing status sync.",
      });
    },
  );
  router.post(
    "/api/admin/console/testing/playlists/:id/publish",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      await pool.execute(
        "UPDATE velotv_testing_demo_playlists SET status='published',updated_at=UTC_TIMESTAMP() WHERE id=?",
        [id],
      );
      await pool.execute(
        "INSERT INTO velotv_admin_activity(admin_id,action,target_id) VALUES (?,?,?)",
        [req.user.id, "testing_demo_playlist_published", id],
      );
      res.json({ id, status: "published" });
    },
  );
  router.post(
    "/api/admin/console/testing/playlists/:id/rollback",
    async (req, res) => {
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const v = z
        .object({
          version: z.number().int().positive(),
          change_note: z.string().trim().max(500).default("Rollback"),
        })
        .strict()
        .parse(req.body);
      const result = await transaction(pool, async (db) => {
        const [[source]] = await db.execute(
          "SELECT playlist_json FROM velotv_testing_playlist_versions WHERE playlist_id=? AND version=?",
          [id, v.version],
        );
        const [[current]] = await db.execute(
          "SELECT * FROM velotv_testing_demo_playlists WHERE id=? FOR UPDATE",
          [id],
        );
        if (!source || !current)
          throw new HttpError(404, "Playlist version not found.");
        const next = current.version + 1;
        await db.execute(
          'UPDATE velotv_testing_demo_playlists SET playlist_json=?,version=?,status="published",updated_by=?,updated_at=UTC_TIMESTAMP() WHERE id=?',
          [JSON.stringify(source.playlist_json), next, req.user.id, id],
        );
        await db.execute(
          "INSERT INTO velotv_testing_playlist_versions(playlist_id,version,playlist_json,change_note,created_by) VALUES (?,?,?,?,?)",
          [
            id,
            next,
            JSON.stringify(source.playlist_json),
            v.change_note,
            req.user.id,
          ],
        );
        return next;
      });
      res.json({ id, version: result });
    },
  );
  router.get("/api/admin/console/testing/feedback", async (req, res) => {
    const status = z
      .enum(["all", "new", "investigating", "fixed", "wont_fix"])
      .default("all")
      .parse(req.query.status);
    const [feedback] = await pool.execute(
      `SELECT f.*,CONCAT(CONVERT(LEFT(d.device_digest,8) USING utf8mb4),'…') device_ref,c.name campaign
      FROM velotv_testing_feedback f JOIN velotv_testing_devices d ON d.id=f.testing_device_id
      JOIN velotv_testing_campaigns c ON c.id=d.campaign_id WHERE (?='all' OR f.status=?) ORDER BY f.created_at DESC LIMIT 300`,
      [status, status],
    );
    res.json({ feedback });
  });
  router.patch("/api/admin/console/testing/feedback/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const v = z
      .object({
        status: z.enum(["new", "investigating", "fixed", "wont_fix"]),
        fixed_version: z.string().trim().max(40).nullable().optional(),
        admin_response: z.string().trim().max(2000).default(""),
      })
      .strict()
      .parse(req.body);
    const [r] = await pool.execute(
      "UPDATE velotv_testing_feedback SET status=?,fixed_version=?,admin_response=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
      [v.status, v.fixed_version ?? null, v.admin_response, id],
    );
    if (!r.affectedRows) throw new HttpError(404, "Feedback not found.");
    res.json({ id });
  });

  // Public app endpoints. Device identifiers are hashed before persistence.
  router.post("/api/apps/testing/register", async (req, res) => {
    await completeExpiredCampaigns(pool);
    const v = z
      .object({
        android_id: z.string().regex(/^[a-f0-9]{16}$/i),
        type: z.number().int().positive().default(1),
        app_version: z.string().max(40).default(""),
        platform: z.enum(["android", "android_tv"]).default("android"),
      })
      .strict()
      .parse(req.body);
    const deviceDigest = digest(v.android_id);
    const [campaigns] = await pool.execute(
      "SELECT * FROM velotv_testing_campaigns WHERE status='active' AND EXISTS(SELECT 1 FROM velotv_testing_campaign_windows w WHERE w.campaign_id=velotv_testing_campaigns.id AND w.starts_at<=UTC_TIMESTAMP() AND w.ends_at>UTC_TIMESTAMP()) ORDER BY id DESC",
    );
    for (const campaign of campaigns) {
      if (!campaign.auto_enrollment) continue;
      const result = await transaction(pool, async (db) => {
        const [[locked]] = await db.execute(
          "SELECT * FROM velotv_testing_campaigns WHERE id=? FOR UPDATE",
          [campaign.id],
        );
        const [[existing]] = await db.execute(
          "SELECT * FROM velotv_testing_devices WHERE campaign_id=? AND device_digest=? FOR UPDATE",
          [campaign.id, deviceDigest],
        );
        if (existing) {
          await db.execute(
            "UPDATE velotv_testing_devices SET app_version=?,platform=?,last_seen_at=UTC_TIMESTAMP() WHERE id=?",
            [v.app_version, v.platform, existing.id],
          );
          return {
            id: existing.id,
            status: existing.status,
            campaign_id: campaign.id,
            already: true,
          };
        }
        const [[{ used }]] = await db.execute(
          "SELECT COUNT(*) used FROM velotv_testing_devices WHERE campaign_id=? AND status IN ('pending','active')",
          [campaign.id],
        );
        const capacityFull = used >= locked.max_devices;
        const status =
          locked.auto_activation && !capacityFull ? "active" : "pending";
        const [insert] = await db.execute(
          'INSERT INTO velotv_testing_devices(campaign_id,device_digest,device_type,app_version,platform,status,approved_at,last_seen_at) VALUES (?,?,?,?,?,?,IF(?="active",UTC_TIMESTAMP(),NULL),UTC_TIMESTAMP())',
          [
            campaign.id,
            deviceDigest,
            v.type,
            v.app_version,
            v.platform,
            status,
            status,
          ],
        );
        return {
          id: insert.insertId,
          status,
          campaign_id: campaign.id,
          already: false,
          capacity_full: capacityFull,
        };
      });
      if (result)
        return res
          .status(result.already ? 200 : 201)
          .json({ enrollment: result });
    }
    res
      .status(200)
      .json({
        enrollment: null,
        reason: "No active campaign capacity is available.",
      });
  });

  router.get("/api/apps/testing/status", async (req, res) => {
    await completeExpiredCampaigns(pool);
    const v = z
      .object({
        android_id: z.string().regex(/^[a-f0-9]{16}$/i),
        type: z.coerce.number().int().positive().default(1),
      })
      .parse(req.query);
    const deviceDigest = digest(v.android_id);
    const [rows] = await pool.execute(
      `SELECT d.id,d.status,d.campaign_id,c.name campaign_name,(SELECT MAX(w2.ends_at) FROM velotv_testing_campaign_windows w2 WHERE w2.campaign_id=c.id AND w2.starts_at<=UTC_TIMESTAMP() AND w2.ends_at>UTC_TIMESTAMP()) active_until,
      c.detailed_tracking,c.default_demo_playlist_id,p.version playlist_version,p.playlist_json
      FROM velotv_testing_devices d JOIN velotv_testing_campaigns c ON c.id=d.campaign_id
      LEFT JOIN velotv_testing_demo_playlists p ON p.id=c.default_demo_playlist_id AND p.status='published'
      WHERE d.device_digest=? AND d.device_type=? AND d.status='active' AND c.status='active'
      AND EXISTS(SELECT 1 FROM velotv_testing_campaign_windows w WHERE w.campaign_id=c.id AND w.starts_at<=UTC_TIMESTAMP() AND w.ends_at>UTC_TIMESTAMP())
      ORDER BY c.id DESC LIMIT 1`,
      [deviceDigest, v.type],
    );
    console.log("rows:", rows);
    if (!rows.length) return res.json({ active: false });
    await pool.execute(
      "UPDATE velotv_testing_devices SET last_seen_at=UTC_TIMESTAMP(),last_playlist_version=COALESCE(?,last_playlist_version) WHERE id=?",
      [rows[0].playlist_version, rows[0].id],
    );
    let playlistData = rows[0].playlist_json;
    if (typeof playlistData === "string") {
      try {
        playlistData = JSON.parse(playlistData);
      } catch {
        playlistData = null;
      }
    }
    res.json({
      active: true,
      testing_device_id: rows[0].id,
      campaign_id: rows[0].campaign_id,
      campaign_name: rows[0].campaign_name,
      ends_at: rows[0].active_until,
      detailed_tracking: Boolean(rows[0].detailed_tracking),
      demo_playlist: playlistData
        ? { version: rows[0].playlist_version, data: playlistData }
        : null,
    });
  });

  router.post("/api/apps/testing/events", async (req, res) => {
    await completeExpiredCampaigns(pool);
    const v = eventSchema.parse(req.body),
      deviceDigest = digest(v.android_id);
    const [[device]] = await pool.execute(
      `SELECT d.id,d.campaign_id,c.detailed_tracking FROM velotv_testing_devices d
      JOIN velotv_testing_campaigns c ON c.id=d.campaign_id WHERE d.device_digest=? AND d.device_type=? AND d.status='active'
      AND c.status='active'
      AND EXISTS(SELECT 1 FROM velotv_testing_campaign_windows w WHERE w.campaign_id=c.id AND w.starts_at<=UTC_TIMESTAMP() AND w.ends_at>UTC_TIMESTAMP())
      ORDER BY c.id DESC LIMIT 1`,
      [deviceDigest, v.type],
    );
    if (!device)
      return res
        .status(403)
        .json({ error: true, message: "No active testing entitlement." });
    if (!device.detailed_tracking)
      return res.json({ accepted: false, tracking_disabled: true });
    const eventId = v.event_id ?? randomUUID(),
      occurred = iso(v.occurred_at ?? new Date().toISOString());
    await transaction(pool, async (db) => {
      const [insert] = await db.execute(
        `INSERT IGNORE INTO velotv_testing_events(testing_device_id,event_uuid,event_type,event_data,occurred_at)
        VALUES (?,?,?,CAST(? AS JSON),?)`,
        [
          device.id,
          eventId,
          v.event_type,
          JSON.stringify(v.data ?? {}),
          occurred,
        ],
      );
      if (!insert.affectedRows) return;
      await db.execute(
        `INSERT INTO velotv_testing_daily_activity(campaign_id,testing_device_id,activity_date,app_opened,playlist_loaded,live_opened,movies_opened,series_opened,playlist_sync_completed,playback_started,playback_completed,playback_errors,last_event_at)
        VALUES (?,?,DATE(?),?,?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE
        app_opened=GREATEST(app_opened,VALUES(app_opened)),
        playlist_loaded=GREATEST(playlist_loaded,VALUES(playlist_loaded)),
        live_opened=GREATEST(live_opened,VALUES(live_opened)),
        movies_opened=GREATEST(movies_opened,VALUES(movies_opened)),
        series_opened=GREATEST(series_opened,VALUES(series_opened)),
        playlist_sync_completed=GREATEST(playlist_sync_completed,VALUES(playlist_sync_completed)),
        playback_started=GREATEST(playback_started,VALUES(playback_started)),
        playback_completed=GREATEST(playback_completed,VALUES(playback_completed)),
        playback_errors=playback_errors+VALUES(playback_errors),last_event_at=GREATEST(last_event_at,VALUES(last_event_at))`,
        [
          device.campaign_id,
          device.id,
          occurred,
          v.event_type === "app_opened" ? 1 : 0,
          v.event_type === "playlist_loaded" ? 1 : 0,
          v.event_type === "live_category_opened" ? 1 : 0,
          v.event_type === "movies_category_opened" ? 1 : 0,
          v.event_type === "series_category_opened" ? 1 : 0,
          v.event_type === "playlist_sync_completed" ? 1 : 0,
          [
            "live_playback_started",
            "movie_playback_started",
            "episode_playback_started",
          ].includes(v.event_type)
            ? 1
            : 0,
          v.event_type === "playback_completed" ? 1 : 0,
          v.event_type === "playback_error" ? 1 : 0,
          occurred,
        ],
      );
      if (
        [
          "live_playback_started",
          "movie_playback_started",
          "episode_playback_started",
          "playback_completed",
        ].includes(v.event_type)
      )
        await db.execute(
          "UPDATE velotv_testing_devices SET last_playback_at=? WHERE id=?",
          [occurred, device.id],
        );
      if (v.event_type === "playback_error")
        await db.execute(
          "UPDATE velotv_testing_devices SET last_error_at=? WHERE id=?",
          [occurred, device.id],
        );
    });
    res.json({ accepted: true, event_id: eventId });
  });

  router.post("/api/apps/testing/feedback", async (req, res) => {
    const v = z
      .object({
        android_id: z.string().regex(/^[a-f0-9]{16}$/i),
        type: z.number().int().positive().default(1),
        category: z
          .enum(["bug", "playback", "playlist", "performance", "ui", "other"])
          .default("other"),
        title: z.string().trim().min(3).max(160),
        description: z.string().trim().min(5).max(5000),
        severity: z
          .enum(["low", "normal", "high", "critical"])
          .default("normal"),
      })
      .strict()
      .parse(req.body);
    const [[device]] = await pool.execute(
      "SELECT d.id FROM velotv_testing_devices d JOIN velotv_testing_campaigns c ON c.id=d.campaign_id WHERE d.device_digest=? AND d.device_type=? AND d.status='active' AND c.status='active' AND EXISTS(SELECT 1 FROM velotv_testing_campaign_windows w WHERE w.campaign_id=c.id AND w.starts_at<=UTC_TIMESTAMP() AND w.ends_at>UTC_TIMESTAMP()) ORDER BY d.id DESC LIMIT 1",
      [digest(v.android_id), v.type],
    );
    if (!device) throw new HttpError(403, "No active testing enrollment.");
    const [r] = await pool.execute(
      "INSERT INTO velotv_testing_feedback(testing_device_id,category,title,description,severity) VALUES (?,?,?,?,?)",
      [device.id, v.category, v.title, v.description, v.severity],
    );
    res.status(201).json({ id: r.insertId });
  });
  return router;
}
module.exports = { testingRoutes };
