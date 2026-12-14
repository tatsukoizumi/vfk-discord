import logging

import requests

from vfk_discord import discord, x
from vfk_discord.config import Settings
from vfk_discord.news import LOGO_URL
from vfk_discord.store import Store

logger = logging.getLogger(__name__)

USERNAME = "vfk_official"
AUTHOR_NAME = f"ヴァンフォーレ甲府 (@{USERNAME})"
# Discord は url が同じ embed の画像を 1 つのギャラリーにまとめる（最大 4 枚）
_GALLERY_MAX = 4
_DESCRIPTION_MAX = 4096
_VIDEO_TYPES = ("video", "animated_gif")
# Discord の添付は 1 ファイル 20 MiB まで（サーバーのブーストで上がるが、既定に合わせる）
_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024


def _first_video(post: x.Post) -> x.Media | None:
    return next((m for m in post.media if m.type in _VIDEO_TYPES), None)


def _video_link(url: str) -> str:
    return f"▶ [動画・GIF を X で見る]({url})"


def build_embeds(post: x.Post, *, video_attached: bool = False) -> list[dict[str, object]]:
    """添付しない動画・GIF は、プレビュー画像を写真と同じギャラリーに並べて X へのリンクを付ける。"""
    url = x.post_url(USERNAME, post.id)
    attached = _first_video(post) if video_attached else None
    images = [m.url for m in post.media if m.type == "photo" and m.url]
    has_unattached_video = False
    for media in post.media:
        if media.type not in _VIDEO_TYPES or media is attached:
            continue
        has_unattached_video = True
        if media.preview_image_url:
            images.append(media.preview_image_url)
    images = images[:_GALLERY_MAX]

    description = post.text
    if has_unattached_video:
        description = f"{description}\n\n{_video_link(url)}".strip()

    embed: dict[str, object] = {
        "author": {"name": AUTHOR_NAME, "url": url, "icon_url": LOGO_URL},
        "url": url,
    }
    if description:
        embed["description"] = description[:_DESCRIPTION_MAX]
    if images:
        embed["image"] = {"url": images[0]}
    gallery: list[dict[str, object]] = [{"url": url, "image": {"url": i}} for i in images[1:]]
    return [embed, *gallery]


def _video_attachment(post: x.Post) -> discord.Attachment | None:
    video = _first_video(post)
    if video is None:
        return None
    data = x.download_video(video, _ATTACHMENT_MAX_BYTES)
    if data is None:
        logger.info("no video variant fits the attachment limit for post %s", post.id)
        return None
    return discord.Attachment(filename=f"{post.id}.mp4", data=data, content_type="video/mp4")


def _send_video(webhook_url: str, post: x.Post, attachment: discord.Attachment) -> None:
    try:
        discord.send_webhook_embeds(webhook_url, [], [attachment])
    except requests.RequestException:
        logger.warning("failed to send video for post %s", post.id, exc_info=True)
        url = x.post_url(USERNAME, post.id)
        discord.send_webhook_embeds(webhook_url, [{"description": _video_link(url)}])


def run(settings: Settings, store: Store) -> None:
    user_id = settings.x_user_id
    saved_id = store.get_latest_x_post_id(user_id)

    if not saved_id:
        # 初回は基準点だけ記録する。送ると過去の投稿がまとめて流れてしまう
        latest_id = x.fetch_latest_post_id(settings.x_bearer_token, user_id)
        if latest_id is not None:
            store.set_latest_x_post_id(user_id, latest_id)
        logger.info("initialized latest post id: %s", latest_id)
        return

    posts = x.fetch_posts_since(settings.x_bearer_token, user_id, saved_id)
    if not posts:
        logger.info("no new posts")
        return

    # 1 件ごとに保存し、送信に失敗したら次回はその投稿から再開する
    for post in posts:
        logger.info("sending post %s", post.id)
        attachment = _video_attachment(post)
        # Discord は同じメッセージ内の添付ファイルを embed より上に表示するので、動画は別に送る
        embeds = build_embeds(post, video_attached=attachment is not None)
        discord.send_webhook_embeds(settings.discord_webhook_url_x, embeds)
        # 動画の送信より先に保存する。後だと、動画で失敗したときに次回も投稿が重ねて送られる
        store.set_latest_x_post_id(user_id, post.id)
        if attachment is not None:
            _send_video(settings.discord_webhook_url_x, post, attachment)
