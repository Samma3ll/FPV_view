import json


def key(finding):
    return f'{finding["id"]}:{finding["in_us"]}:{finding["out_us"]}'


def corrections(connection, project):
    by_media = {}
    for row in connection.execute(
        """SELECT r.media, r.finding, r.correction FROM finding_reviews r
        JOIN media m ON m.id=r.media AND m.fingerprint=r.fingerprint WHERE m.project=?""", (project,)
    ):
        by_media.setdefault(row["media"], {})[row["finding"]] = json.loads(row["correction"])
    return by_media


def apply(finding, saved):
    identifier = key(finding)
    item = {**finding, "review_key": identifier}
    correction = saved.get(identifier)
    if not correction:
        return item
    if correction["rejected"]:
        return item | {"review_state": "rejected"}
    label = correction["label"]
    description = correction["description"]
    item.update(
        in_us=correction["in_us"], out_us=correction["out_us"],
        tags=[label], reason=description, review_state="corrected",
    )
    item.pop("vision", None)
    if finding.get("event"):
        item.update(event=correction["event"], event_us=correction["event_us"], strength=1.1)
    return item
