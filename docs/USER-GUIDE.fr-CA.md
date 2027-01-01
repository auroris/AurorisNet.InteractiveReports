# Guide du rapport interactif

Ce guide explique comment lire un rapport : chercher, trier, filtrer, télécharger, changer d’affichage et imprimer. Un rapport n’offre que les commandes choisies par son auteur. Le vôtre peut donc en montrer moins.

Vos changements ne touchent que votre écran. Ils ne modifient ni les données ni le rapport des autres.

## Rechercher

Tapez un mot dans la zone **Rechercher**, puis appuyez sur Entrée. Le rapport garde les lignes qui contiennent ce texte, en majuscules ou en minuscules, dans l’une des colonnes de texte. Les nombres et les dates n’y sont généralement pas compris.

La recherche apparaît alors dans une étiquette sous la barre d’outils. Pour l’annuler, sélectionnez le × de l’étiquette.

Selon la base de données, les accents peuvent compter. Si « ecole » ne donne rien, essayez « école » ou « École ».

Pour chercher dans une seule colonne, sélectionnez la loupe à gauche de la zone et choisissez la colonne. Tapez ensuite :

| Colonne | Ce qu’il faut taper | Lignes trouvées |
|---|---|---|
| Texte | un mot ou une partie de mot | celles qui contiennent ce texte |
| Nombre | un nombre, comme `1234,5` | celles qui ont exactement ce nombre |
| Date | une date comme `2026-03-31` | celles de cette journée, peu importe l’heure |
| Oui ou non | `vrai` ou `faux` | celles qui ont cette valeur |

Pour revenir à la recherche habituelle, choisissez **Toutes les colonnes de texte** au même endroit.

## Trier

Sélectionnez l’en-tête d’une colonne, puis **Trier en ordre croissant** ou **Trier en ordre décroissant**. Une flèche dans l’en-tête indique l’ordre actuel. Pour trier selon plusieurs colonnes, ouvrez **Actions**, puis **Trier…**.

## Filtrer

La façon la plus simple est de choisir une valeur dans une liste :

1. Sélectionnez l’en-tête de la colonne, puis **Filtrer par valeur…**.
2. Choisissez une valeur. Si la liste est longue, tapez quelques lettres pour la réduire.

Vous pouvez aussi taper une valeur et sélectionner **Utiliser la valeur saisie**. L’astérisque remplace n’importe quels caractères : `Acme*` trouve tout ce qui commence par « Acme ».

Chaque filtre a son étiquette sous la barre d’outils. La case à cocher le suspend, et le × le retire. Quand il y a plusieurs filtres, une ligne doit répondre à tous.

La commande **Filtrer…** accepte une condition écrite, par exemple `MONTANT > 1000`. Les boutons de la fenêtre insèrent les noms des colonnes et des fonctions.

## Parcourir les pages

Les flèches au bas du rapport mènent à la première page, à la précédente, à la suivante et à la dernière. Le texte entre elles, comme « 1 à 50 sur 500 lignes », dit où vous êtes. Pour voir plus de lignes à la fois, ouvrez **Actions**, puis **Pagination**.

## Changer d’affichage

Les boutons de la barre d’outils montrent les mêmes données autrement :

- **Grille** : une ligne par élément.
- **Regrouper** : une ligne par groupe, avec le nombre de lignes et, au choix, des sommes ou des moyennes.
- **Tableau croisé** : les valeurs d’une colonne deviennent des en-têtes.
- **Graphique** : des barres, des courbes, des secteurs et d’autres formes.
- **Calendrier** : les éléments placés selon leur date.

Le bouton **Grille** ramène toujours à la liste. Si une liste **Rapport enregistré** est affichée, elle propose des présentations déjà prêtes.

Pour annuler tous vos changements, ouvrez **Actions**, puis **Réinitialiser**.

## Télécharger

Ouvrez **Actions**, puis **Télécharger**, et choisissez un format :

- **Excel** : un classeur, le meilleur choix pour Excel. Les numéros de téléphone et les dates y restent intacts.
- **CSV** : un fichier de texte que la plupart des logiciels savent lire.
- **HTML** : un document à ouvrir dans le navigateur, prêt à imprimer.

Le fichier contient toutes les lignes qui répondent à votre recherche et à vos filtres, et non seulement la page affichée.

## Imprimer

Si **Imprimer…** figure dans le menu **Actions**, cette commande ouvre la fenêtre d’impression du site. Sinon, téléchargez le rapport en **HTML**, ouvrez le fichier et imprimez-le à partir du navigateur. Vous pouvez aussi l’y enregistrer en PDF.

## Utiliser le clavier

- Tab passe d’une commande à l’autre. Entrée ouvre un menu ou choisit une commande.
- Dans un menu ou une liste de valeurs, les flèches haut et bas passent d’un choix à l’autre. La flèche droite ouvre un sous-menu.
- Échap ferme le menu ou la fenêtre.

## Si quelque chose ne va pas

- **Aucune donnée trouvée.** Aucune ligne ne répond à la recherche et aux filtres. Retirez une étiquette, ou choisissez **Réinitialiser**.
- Un message rouge signifie que la dernière action a échoué. Le rapport garde ses réglages précédents.
- **Connectez-vous pour utiliser ce rapport.** Le rapport exige un compte. Si vous en avez déjà un, communiquez avec les responsables du site.
