import { Phone } from "@/components/ui/Phone";
import { hero } from "@/content/ynara";
import { HeroPapers } from "./HeroPapers";
import { HeroPlayback } from "./HeroPlayback";
import { HeroThread } from "./HeroThread";
import "./stage.css";
import "./Hero.css";
import "./HeroMotion.css";

/**
 * Capítulo 00 — la portada. Una mesa clara vista desde arriba: a la izquierda va el lío
 * del día, en el medio el celular con la app de verdad y a la derecha la frase.
 */
export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title" data-wipe-tone="stone">
      <div className="hero-table" aria-hidden="true" />
      <div className="hero-text">
        <h1 id="hero-title" className="hero-title">
          {hero.title.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </h1>
        <p className="hero-what">{hero.what}</p>
        <p className="hero-lead">{hero.lead}</p>
        <div className="hero-ctas">
          <a className="hero-cta-primary" href={hero.ctaPrimary.href}>
            {hero.ctaPrimary.label}
          </a>
          <a className="hero-cta-secondary" href={hero.ctaSecondary.href}>
            {hero.ctaSecondary.label}
          </a>
        </div>
      </div>
      <div className="hero-scene">
        <HeroPlayback />
        <HeroPapers />
        <Phone
          className="hero-phone"
          screen={hero.screen}
          sizes="(max-width: 899px) 66vw, (max-aspect-ratio: 1/1) 26rem, min(19vw, 38vh)"
        />
        <HeroThread />
      </div>
    </section>
  );
}
