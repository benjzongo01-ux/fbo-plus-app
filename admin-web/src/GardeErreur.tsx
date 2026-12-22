import { Component, type ReactNode } from "react";

/** Une donnée inattendue ne doit pas rendre toute l'administration blanche : seule la page concernée s'arrête. */
export class GardeErreur extends Component<{ children: ReactNode }, { erreur: boolean }> {
  state = { erreur: false };

  static getDerivedStateFromError() {
    return { erreur: true };
  }

  componentDidCatch(erreur: unknown) {
    console.error("Page interrompue", erreur);
  }

  render() {
    if (!this.state.erreur) return this.props.children;
    return (
      <div className="carte">
        <h2>Cette page ne peut pas s'afficher</h2>
        <p className="discret">Une donnée est mal enregistrée. Les autres pages restent utilisables.</p>
        <button onClick={() => this.setState({ erreur: false })}>Réessayer</button>
      </div>
    );
  }
}
