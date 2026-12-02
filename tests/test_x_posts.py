from collections.abc import Sequence

import pytest
import requests

from vfk_discord import discord, x, x_posts
from vfk_discord.config import Settings
from vfk_discord.news import LOGO_URL
from vfk_discord.store import Store

USER_ID = "123"
WEBHOOK_URL = "https://discord.com/api/webhooks/1/abc"
POST_URL = "https://x.com/vfk_official/status/101"

SETTINGS = Settings(
    discord_webhook_url_match="",
    discord_webhook_url_team="",
    discord_webhook_url_other="",
    discord_bot_token="",
    discord_match_channel_id="",
    match_calendar_ics_url="",
    x_bearer_token="token",
    x_user_id=USER_ID,
    discord_webhook_url_x=WEBHOOK_URL,
)


def _photo(name: str) -> x.Media:
    return x.Media(
        type="photo", url=f"https://pbs.twimg.com/media/{name}.jpg", preview_image_url=None
    )


def _video(media_type: str = "video") -> x.Media:
    return x.Media(type=media_type, url=None, preview_image_url="https://pbs.twimg.com/v.jpg")


def _post(post_id: str = "101", text: str = "本文", media: tuple[x.Media, ...] = ()) -> x.Post:
    return x.Post(id=post_id, text=text, created_at="2026-11-24T03:00:00.000Z", media=media)


class TestBuildEmbeds:
    def test_text_only(self) -> None:
        assert x_posts.build_embeds(_post()) == [
            {
                "author": {
                    "name": "ヴァンフォーレ甲府 (@vfk_official)",
                    "url": POST_URL,
                    "icon_url": LOGO_URL,
                },
                "url": POST_URL,
                "description": "本文",
                "timestamp": "2026-11-24T03:00:00.000Z",
            }
        ]

    def test_photos_become_gallery_up_to_four(self) -> None:
        photos = tuple(_photo(f"p{i}") for i in range(5))
        embeds = x_posts.build_embeds(_post(media=photos))

        assert len(embeds) == 4
        assert {e["url"] for e in embeds} == {POST_URL}
        assert [e["image"] for e in embeds] == [
            {"url": f"https://pbs.twimg.com/media/p{i}.jpg"} for i in range(4)
        ]
        assert embeds[0]["description"] == "本文"
        assert all("description" not in e for e in embeds[1:])

    @pytest.mark.parametrize("media_type", ["video", "animated_gif"])
    def test_unattached_video_shows_preview_large_with_link(self, media_type: str) -> None:
        video = _video(media_type)
        [embed] = x_posts.build_embeds(_post(media=(video,)))

        assert embed["image"] == {"url": "https://pbs.twimg.com/v.jpg"}
        assert "thumbnail" not in embed
        assert embed["description"] == f"本文\n\n▶ [動画・GIF を X で見る]({POST_URL})"

    def test_attached_video_has_no_preview_or_link(self) -> None:
        [embed] = x_posts.build_embeds(_post(media=(_video(),)), video_attached=True)

        assert "image" not in embed
        assert embed["description"] == "本文"

    def test_preview_joins_photo_gallery(self) -> None:
        embeds = x_posts.build_embeds(_post(media=(_photo("p0"), _video())))

        assert [e["image"] for e in embeds] == [
            {"url": "https://pbs.twimg.com/media/p0.jpg"},
            {"url": "https://pbs.twimg.com/v.jpg"},
        ]

    def test_media_only_post_has_no_description(self) -> None:
        [embed] = x_posts.build_embeds(_post(text="", media=(_photo("p0"),)))
        assert "description" not in embed

    def test_long_text_is_truncated(self) -> None:
        [embed] = x_posts.build_embeds(_post(text="あ" * 5000))
        assert embed["description"] == "あ" * 4096


class FakeStore(Store):
    def __init__(self, latest_x_post_id: str = "") -> None:
        self.latest_x_post_id = latest_x_post_id

    def get_latest_x_post_id(self, user_id: str) -> str:
        assert user_id == USER_ID
        return self.latest_x_post_id

    def set_latest_x_post_id(self, user_id: str, post_id: str) -> None:
        assert user_id == USER_ID
        self.latest_x_post_id = post_id


class FakeWebhook:
    def __init__(self, fail_on: str | None = None, attachment_status: int | None = None) -> None:
        self.sent: list[str] = []
        self.messages: list[tuple[list[dict[str, object]], list[discord.Attachment]]] = []
        self._fail_on = fail_on
        self._attachment_status = attachment_status

    def __call__(
        self,
        webhook_url: str,
        embeds: list[dict[str, object]],
        attachments: Sequence[discord.Attachment] = (),
    ) -> None:
        assert webhook_url == WEBHOOK_URL
        url = str(embeds[0]["url"])
        if self._fail_on is not None and url.endswith(self._fail_on):
            raise RuntimeError("webhook failed")
        if attachments and self._attachment_status is not None:
            response = requests.Response()
            response.status_code = self._attachment_status
            raise requests.HTTPError(response=response)
        self.sent.append(url.rsplit("/", 1)[-1])
        self.messages.append((embeds, list(attachments)))


def _patch(
    monkeypatch: pytest.MonkeyPatch,
    *,
    latest: str | None = None,
    since: list[str] | None = None,
    posts: list[x.Post] | None = None,
    webhook: FakeWebhook | None = None,
    video: bytes | None = None,
) -> FakeWebhook:
    webhook = webhook or FakeWebhook()
    posts = posts or [_post(post_id) for post_id in since or []]
    monkeypatch.setattr(x, "download_video", lambda media, max_bytes: video)
    monkeypatch.setattr(x, "fetch_latest_post_id", lambda token, user_id: latest)
    monkeypatch.setattr(x, "fetch_posts_since", lambda token, user_id, since_id: posts)
    monkeypatch.setattr(discord, "send_webhook_embeds", webhook)
    return webhook


def test_first_run_records_latest_without_sending(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(monkeypatch, latest="100")
    store = FakeStore()

    x_posts.run(SETTINGS, store)

    assert store.latest_x_post_id == "100"
    assert webhook.sent == []


def test_first_run_without_posts_keeps_store_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch(monkeypatch, latest=None)
    store = FakeStore()

    x_posts.run(SETTINGS, store)

    assert store.latest_x_post_id == ""


def test_sends_new_posts_oldest_first(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(monkeypatch, since=["101", "102"])
    store = FakeStore("100")

    x_posts.run(SETTINGS, store)

    assert webhook.sent == ["101", "102"]
    assert store.latest_x_post_id == "102"


def test_failed_send_keeps_last_sent_id(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(monkeypatch, since=["101", "102", "103"], webhook=FakeWebhook(fail_on="102"))
    store = FakeStore("100")

    with pytest.raises(RuntimeError):
        x_posts.run(SETTINGS, store)

    assert webhook.sent == ["101"]
    assert store.latest_x_post_id == "101"


def test_video_is_attached(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(monkeypatch, posts=[_post("101", media=(_video(),))], video=b"mp4")

    x_posts.run(SETTINGS, FakeStore("100"))

    [(embeds, attachments)] = webhook.messages
    assert attachments == [
        discord.Attachment(filename="101.mp4", data=b"mp4", content_type="video/mp4")
    ]
    assert "image" not in embeds[0]


def test_video_without_fitting_variant_falls_back_to_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    webhook = _patch(monkeypatch, posts=[_post("101", media=(_video(),))], video=None)

    x_posts.run(SETTINGS, FakeStore("100"))

    [(embeds, attachments)] = webhook.messages
    assert attachments == []
    assert embeds[0]["image"] == {"url": "https://pbs.twimg.com/v.jpg"}


def test_too_large_attachment_falls_back_to_preview(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(
        monkeypatch,
        posts=[_post("101", media=(_video(),))],
        video=b"mp4",
        webhook=FakeWebhook(attachment_status=413),
    )
    store = FakeStore("100")

    x_posts.run(SETTINGS, store)

    [(embeds, attachments)] = webhook.messages
    assert attachments == []
    assert embeds[0]["image"] == {"url": "https://pbs.twimg.com/v.jpg"}
    assert store.latest_x_post_id == "101"


def test_other_attachment_error_is_raised(monkeypatch: pytest.MonkeyPatch) -> None:
    webhook = _patch(
        monkeypatch,
        posts=[_post("101", media=(_video(),))],
        video=b"mp4",
        webhook=FakeWebhook(attachment_status=500),
    )
    store = FakeStore("100")

    with pytest.raises(requests.HTTPError):
        x_posts.run(SETTINGS, store)

    assert webhook.messages == []
    assert store.latest_x_post_id == "100"
