package com.benjo.fboplus.data

/**
 * Onglet Santé : des besoins du quotidien, jamais des maladies.
 * Une appli ne peut pas associer un produit Forever à une maladie : ce n'est pas un médicament
 * (danger pour les malades, règles de Google Play, Company Policy).
 */
data class BienEtre(
    val nom: String,
    val emoji: String,
    val description: String,
    val produitsRefs: List<String>
)

const val AVERTISSEMENT_SANTE =
    "Ces produits ne sont pas des médicaments et ne remplacent ni un traitement ni l'avis d'un médecin."

val BIEN_ETRE = listOf(
    BienEtre(
        nom = "Digestion et transit",
        emoji = "🌿",
        description = "Aide à garder une bonne digestion, un transit régulier et l'équilibre de la flore intestinale.",
        produitsRefs = listOf("15", "34", "77", "200", "610", "464", "68")
    ),
    BienEtre(
        nom = "Énergie et vitalité",
        emoji = "⚡",
        description = "Donne de l'énergie à l'organisme et aide à réduire la fatigue de tous les jours.",
        produitsRefs = listOf("721", "36", "26", "504", "439", "188", "215", "37", "207", "68")
    ),
    BienEtre(
        nom = "Équilibre de l'organisme",
        emoji = "🌱",
        description = "Aide au bon maintien de l'organisme au quotidien.",
        produitsRefs = listOf("15", "716", "439", "37", "68", "456", "457", "458", "459")
    ),
    BienEtre(
        nom = "Articulations et mobilité",
        emoji = "🤸",
        description = "Contribue à la souplesse et au confort des articulations.",
        produitsRefs = listOf("196", "551", "264", "205")
    ),
    BienEtre(
        nom = "Muscles et sport",
        emoji = "💪",
        description = "Accompagne l'effort et la détente des muscles après l'activité.",
        produitsRefs = listOf("64", "205", "504", "656", "721")
    ),
    BienEtre(
        nom = "Cœur et circulation",
        emoji = "❤️",
        description = "Contribue au bon fonctionnement du cœur et de la circulation.",
        produitsRefs = listOf("312", "376", "504", "65")
    ),
    BienEtre(
        nom = "Gestion du poids",
        emoji = "⚖️",
        description = "Accompagne une alimentation équilibrée et une activité physique régulière.",
        produitsRefs = listOf("71", "289", "463", "470", "471", "547", "548", "659")
    ),
    BienEtre(
        nom = "Équilibre de la glycémie",
        emoji = "🍃",
        description = "Aide à maintenir une glycémie normale, avec une alimentation équilibrée. Ne changez jamais un traitement sans votre médecin.",
        produitsRefs = listOf("289", "71", "464")
    ),
    BienEtre(
        nom = "Défenses naturelles",
        emoji = "🛡️",
        description = "Soutient les défenses naturelles de l'organisme.",
        produitsRefs = listOf("48", "27", "355", "72", "65", "566", "676", "36", "26")
    ),
    BienEtre(
        nom = "Détente et repos",
        emoji = "😌",
        description = "Pour un moment de calme et un quotidien plus serein.",
        produitsRefs = listOf("200", "207", "439")
    ),
    BienEtre(
        nom = "Concentration et mémoire",
        emoji = "🧠",
        description = "Soutient la concentration et la clarté d'esprit.",
        produitsRefs = listOf("622", "376", "188")
    ),
    BienEtre(
        nom = "Beauté de la peau",
        emoji = "✨",
        description = "Hydrate, nourrit et adoucit la peau.",
        produitsRefs = listOf("15", "51", "61", "63", "40", "612", "205", "187", "613")
    ),
    BienEtre(
        nom = "Beauté des cheveux",
        emoji = "💆",
        description = "Nourrit les cheveux et leur donne force et brillance.",
        produitsRefs = listOf("640", "641", "642", "613")
    ),
    BienEtre(
        nom = "Lèvres, bouche et dents",
        emoji = "😊",
        description = "Prend soin des lèvres, des dents et des gencives au quotidien.",
        produitsRefs = listOf("22", "28", "206")
    ),
    BienEtre(
        nom = "Os solides",
        emoji = "🦴",
        description = "Contribue au maintien d'os et de dents solides.",
        produitsRefs = listOf("206", "37")
    ),
    BienEtre(
        nom = "Bien-être de l'homme",
        emoji = "👨",
        description = "Soutient la vitalité masculine au quotidien.",
        produitsRefs = listOf("374", "215", "36")
    ),
    BienEtre(
        nom = "Bien-être de la femme",
        emoji = "🌸",
        description = "Soutient l'équilibre et la vitalité de la femme.",
        produitsRefs = listOf("375", "34", "439", "27")
    ),
    BienEtre(
        nom = "Confort de la vue",
        emoji = "👁️",
        description = "Contribue au maintien d'une bonne vue.",
        produitsRefs = listOf("624", "72")
    )
)
