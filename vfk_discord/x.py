import html
import logging
from dataclasses import dataclass

import requests

logger = logging.getLogger(__name__)

API_BASE = "https://api.x.com/2"
_TIMEOUT = 30
_MAX_RESULTS = 100
# 引用ポストは本人の投稿として返るので除外されない
_EXCLUDE = "replies,retweets"
_POST_FIELDS = {
    "tweet.fields": "created_at,entities,attachments",
    "expansions": "attachments.media_keys",
    "media.fields": "type,url,preview_image_url,variants",
}


@dataclass(frozen=True)
class Variant:
    url: str
    content_type: str
    bit_rate: int | None  # HLS（application/x-mpegURL）には無い


@dataclass(frozen=True)
class Media:
    type: str  # photo / video / animated_gif
    url: str | None  # photo のみ
    preview_image_url: str | None  # video / animated_gif のみ
    variants: tuple[Variant, ...] = ()  # video / animated_gif のみ


@dataclass(frozen=True)
class Post:
    id: str
    text: str
    created_at: str
    media: tuple[Media, ...]


def post_url(username: str, post_id: str) -> str:
    return f"https://x.com/{username}/status/{post_id}"


def _dict(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise TypeError(f"unexpected response: {value!r}")
    return {str(k): v for k, v in value.items()}


def _list(value: object) -> list[object]:
    if not isinstance(value, list):
        raise TypeError(f"unexpected response: {value!r}")
    return value


def _optional_str(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _optional_int(value: object) -> int | None:
    return value if isinstance(value, int) else None


def _parse_variants(raw: object) -> tuple[Variant, ...]:
    variants = []
    for raw_variant in _list(raw):
        variant = _dict(raw_variant)
        variants.append(
            Variant(
                url=str(variant.get("url", "")),
                content_type=str(variant.get("content_type", "")),
                bit_rate=_optional_int(variant.get("bit_rate")),
            )
        )
    return tuple(variants)


def _display_text(post: dict[str, object]) -> str:
    """t.co を展開し、添付メディアを指す t.co は消す（画像は embed に出すため）。"""
    text = str(post.get("text", ""))
    entities = _dict(post.get("entities", {}))
    for raw_url in _list(entities.get("urls", [])):
        url = _dict(raw_url)
        short = str(url.get("url", ""))
        if not short:
            continue
        if url.get("media_key") or str(url.get("display_url", "")).startswith("pic."):
            text = text.replace(short, "")
        else:
            text = text.replace(short, str(url.get("expanded_url", short)))
    # X API の text は &amp; などが HTML エスケープされたまま返る
    return html.unescape(text).strip()


def parse_page(body: object) -> tuple[list[Post], str | None]:
    """User Posts timeline のレスポンスから（新しい順の投稿, next_token）を取り出す。"""
    root = _dict(body)
    includes = _dict(root.get("includes", {}))
    media_by_key: dict[str, Media] = {}
    for raw_media in _list(includes.get("media", [])):
        media = _dict(raw_media)
        media_by_key[str(media["media_key"])] = Media(
            type=str(media.get("type", "")),
            url=_optional_str(media.get("url")),
            preview_image_url=_optional_str(media.get("preview_image_url")),
            variants=_parse_variants(media.get("variants", [])),
        )

    posts: list[Post] = []
    for raw_post in _list(root.get("data", [])):
        post = _dict(raw_post)
        attachments = _dict(post.get("attachments", {}))
        keys = [str(k) for k in _list(attachments.get("media_keys", []))]
        posts.append(
            Post(
                id=str(post["id"]),
                text=_display_text(post),
                created_at=str(post.get("created_at", "")),
                media=tuple(media_by_key[k] for k in keys if k in media_by_key),
            )
        )

    next_token = _dict(root.get("meta", {})).get("next_token")
    return posts, next_token if isinstance(next_token, str) else None


def _get_page(bearer_token: str, user_id: str, params: dict[str, str]) -> object:
    response = requests.get(
        f"{API_BASE}/users/{user_id}/tweets",
        headers={"Authorization": f"Bearer {bearer_token}"},
        params={"exclude": _EXCLUDE, **params},
        timeout=_TIMEOUT,
    )
    response.raise_for_status()
    body: object = response.json()
    return body


def fetch_latest_post_id(bearer_token: str, user_id: str) -> str | None:
    # 課金は返った投稿数に比例するので、API が許す最小の 5 件だけ取る
    posts, _ = parse_page(_get_page(bearer_token, user_id, {"max_results": "5"}))
    return posts[0].id if posts else None


def fetch_posts_since(bearer_token: str, user_id: str, since_id: str) -> list[Post]:
    """since_id より新しい投稿を古い順に返す。"""
    posts: list[Post] = []
    params = {"since_id": since_id, "max_results": str(_MAX_RESULTS), **_POST_FIELDS}
    while True:
        page, next_token = parse_page(_get_page(bearer_token, user_id, params))
        posts.extend(page)
        if next_token is None:
            break
        params = {**params, "pagination_token": next_token}
    posts.reverse()
    return posts


def _content_length(url: str) -> int | None:
    response = requests.head(url, allow_redirects=True, timeout=_TIMEOUT)
    response.raise_for_status()
    length = response.headers.get("Content-Length")
    return int(length) if length is not None and length.isdigit() else None


def _download(url: str, max_bytes: int) -> bytes | None:
    """HEAD の Content-Length が実際と違っても上限を超えて読み込まないよう、流しながら数える。"""
    with requests.get(url, stream=True, timeout=_TIMEOUT) as response:
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_content(chunk_size=1024 * 1024):
            data.extend(chunk)
            if len(data) > max_bytes:
                return None
    return bytes(data)


def download_video(media: Media, max_bytes: int) -> bytes | None:
    """max_bytes 以下の mp4 のうち bit_rate が最大のものを取得する。収まるものが無ければ None。"""
    mp4s = sorted(
        (v for v in media.variants if v.content_type == "video/mp4"),
        key=lambda v: v.bit_rate or 0,
        reverse=True,
    )
    for variant in mp4s:
        try:
            size = _content_length(variant.url)
            if size is None or size > max_bytes:
                continue
            data = _download(variant.url, max_bytes)
        except requests.RequestException:
            logger.warning("failed to fetch video variant %s", variant.url, exc_info=True)
            continue
        if data is not None:
            return data
    return None
