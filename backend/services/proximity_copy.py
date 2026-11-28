"""English and Hindi notification copy for Expo delivery."""

ANIMALS_HI = {
    "elephant": "हाथी", "tiger": "बाघ", "leopard": "तेंदुआ", "lion": "शेर",
    "sloth_bear": "स्लॉथ भालू", "wild_boar": "जंगली सूअर", "deer": "चीतल",
}


def normal_copy(language, nearby):
    if language == "hi":
        if nearby:
            return "आस-पास वन्यजीव चेतावनी", "नवीनतम चेतावनी के लिए जोखिम मानचित्र खोलें।"
        return "रिपोर्ट अपडेट", "अपडेट देखने के लिए Forest Guard AI खोलें।"
    if nearby:
        return "Nearby wildlife alert", "Open the risk map for the latest warning."
    return "Report update", "Open Forest Guard AI for the update."


def urgent_copy(language, data):
    high = data["severity"] == "high"
    test = data.get("test", False)
    distance = data.get("distance_km")
    if language == "hi":
        title = "अत्यावश्यक वन्यजीव चेतावनी" if high else "आस-पास वन्यजीव चेतावनी"
        if test:
            return f"परीक्षण · {title}", "यह केवल इस उपकरण के लिए एक परीक्षण सूचना है।"
        animal = ANIMALS_HI.get(data["species"], "वन्यजीव")
        risk = "उच्च जोखिम" if high else "मध्यम जोखिम"
        body = f"आपके निगरानी स्थान के पास {animal} दिखने की पुष्टि हुई है ({risk})।"
        if distance is not None:
            body += (f" मानचित्र पर दिखाए गए क्षेत्र के केंद्र से लगभग {distance} किमी।"
                     if distance else " मानचित्र पर दिखाए गए क्षेत्र के केंद्र से 1 किमी से कम।")
        guidance = ("रिपोर्ट किए गए क्षेत्र से दूर रहें और वन विभाग के निर्देश मानें।" if high
                    else "सावधानी बरतें और जोखिम मानचित्र देखें।")
    else:
        title = "Urgent Wildlife Alert" if high else "Nearby Wildlife Warning"
        if test:
            return f"TEST · {title}", "This is a test notification for this device only."
        species = data["species"]
        animal = species.replace("_", " ") if species in ANIMALS_HI else "wildlife"
        risk = "high-risk " if high else ""
        body = f"A verified {risk}{animal} sighting has been reported near your monitored location."
        if distance is not None:
            body += (f" About {distance} km to the mapped area center."
                     if distance else " Under 1 km to the mapped area center.")
        guidance = ("Avoid the reported area and follow forest authority guidance." if high
                    else "Exercise caution and view the risk map.")
    return title, f"{body} {guidance}"
